using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace XM.Native {
    // Only the picker selects a source. Renderer and model responses never supply a filename or filter.
    internal sealed class LocalCut {
        readonly FileInfo source;
        readonly long length;
        readonly DateTime modified;
        readonly string ffmpeg, probe;
        readonly int width, height;
        readonly bool audio;
        readonly double duration;
        internal readonly string Id = Guid.NewGuid().ToString("N");
        static readonly CultureInfo Invariant = CultureInfo.InvariantCulture;
        static string Seconds(double n) { return n.ToString("0.######", Invariant); }

        static double Number(object value, double min, double max) {
            double n;
            if (!double.TryParse(Convert.ToString(value, Invariant), NumberStyles.Float, Invariant, out n) ||
                double.IsNaN(n) || double.IsInfinity(n) || n < min || n > max)
                throw new ArgumentException("剪辑参数或时间超出范围，请重新生成方案。");
            return n;
        }

        internal LocalCut(string file, string ffmpegPath, string probePath, CancellationToken token) {
            if (!new[] { ".mp4", ".mov", ".m4v" }.Contains(Path.GetExtension(file), StringComparer.OrdinalIgnoreCase))
                throw new IOException("请选择 MP4、MOV 或 M4V 视频。");
            source = new FileInfo(file);
            length = source.Length;
            modified = source.LastWriteTimeUtc;
            ffmpeg = ffmpegPath;
            probe = probePath;
            var info = Probe(source.FullName, token);
            var streams = J.Arr(J.Get(info, "streams"));
            var video = streams.FirstOrDefault(s => J.Str(s, "codec_type") == "video" && J.Num(J.Get(s, "disposition"), "attached_pic") == 0);
            width = (int)J.Num(video, "width");
            height = (int)J.Num(video, "height");
            if (width < 1 || height < 1) throw new IOException("未找到有效视频轨。");
            if (Math.Abs(J.Arr(J.Get(video, "side_data_list")).Select(side => J.Num(side, "rotation")).FirstOrDefault() % 180) == 90) {
                int w = width; width = height; height = w;
            }
            audio = streams.Any(s => J.Str(s, "codec_type") == "audio");
            duration = Duration(info);
            Validate();
        }

        internal object Metadata() {
            return J.Obj("id", Id, "name", source.Name, "width", width, "height", height, "hasAudio", audio, "duration", duration);
        }

        void Validate() {
            source.Refresh();
            if (!source.Exists || length != source.Length || modified != source.LastWriteTimeUtc)
                throw new IOException("源视频已更改或移动，请重新选择并分析。");
        }

        object Probe(string path, CancellationToken token) {
            var output = new StringBuilder();
            Run(probe, new[] { "-v", "error", "-protocol_whitelist", "file", "-f", "mov", "-show_entries",
                "format=duration:stream=width,height,codec_type:stream_disposition=attached_pic:stream_side_data=rotation",
                "-of", "json", path }, token, line => output.AppendLine(line), null);
            return J.Decode(output.ToString());
        }

        static double Duration(object info) {
            double value;
            if (!double.TryParse(J.Str(J.Get(info, "format"), "duration"), NumberStyles.Float, Invariant, out value) ||
                !(value > 0) || double.IsInfinity(value)) throw new IOException("无法读取视频时长。");
            return value;
        }

        static void Run(string exe, IEnumerable<string> args, CancellationToken token, Action<string> stdout, Action<string> log) {
            token.ThrowIfCancellationRequested();
            var start = new ProcessStartInfo(exe, string.Join(" ", args.Select(J.Quote))) {
                CreateNoWindow = true, UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
            };
            using (var process = new Process { StartInfo = start }) {
                var errors = new Queue<string>();
                process.OutputDataReceived += (sender, e) => { if (e.Data != null) stdout(e.Data); };
                process.ErrorDataReceived += (sender, e) => {
                    if (string.IsNullOrWhiteSpace(e.Data)) return;
                    if (log != null) log(e.Data);
                    if (errors.Count >= 4) errors.Dequeue();
                    errors.Enqueue(e.Data.Substring(0, Math.Min(e.Data.Length, 150)));
                };
                process.Start();
                using (token.Register(() => {
                    try { if (!process.HasExited) process.Kill(); }
                    catch (InvalidOperationException) {}
                    catch (System.ComponentModel.Win32Exception) {}
                })) {
                    process.BeginOutputReadLine();
                    process.BeginErrorReadLine();
                    process.WaitForExit();
                }
                token.ThrowIfCancellationRequested();
                if (process.ExitCode != 0) throw new IOException("视频处理失败，请检查视频格式和磁盘空间。" + string.Join("\n", errors));
            }
        }

        static Action<string> Progress(double seconds, Action<int> progress) {
            int previous = -1;
            return line => {
                const string key = "out_time_us=";
                long us;
                if (progress == null || !line.StartsWith(key, StringComparison.Ordinal) ||
                    !long.TryParse(line.Substring(key.Length), out us)) return;
                int percent = (int)Math.Max(0, Math.Min(99, us / 10000.0 / seconds));
                if (percent > previous) { previous = percent; progress(percent); }
            };
        }

        static readonly Regex Detection = new Regex(@"(silence_start|silence_end|black_start|black_end):\s*(-?[0-9.+eE-]+)");
        internal object Analyze(object input, CancellationToken token, Action<int> progress) {
            Validate();
            bool black = J.Bool(input, "black"), silence = J.Bool(input, "silence");
            if (silence && !audio) throw new IOException("视频没有音轨，无法检测静音。");
            var blacks = new List<double[]>();
            var silences = new List<double[]>();
            if (black || silence) {
                var args = new List<string> { "-nostdin", "-hide_banner", "-nostats", "-progress", "pipe:1",
                    "-protocol_whitelist", "file", "-f", "mov", "-i", source.FullName };
                if (black) args.AddRange(new[] { "-map", "0:V:0", "-vf", "blackdetect=d=" +
                    Seconds(Number(J.Get(input, "minBlack", 0.5), 0.2, 60)) + ":pic_th=0.98:pix_th=0.10" });
                if (silence) args.AddRange(new[] { "-map", "0:a:0", "-af", "silencedetect=noise=-35dB:d=" +
                    Seconds(Number(J.Get(input, "minSilence", 1.0), 0.2, 60)) });
                args.AddRange(new[] { "-f", "null", "-" });
                double blackAt = -1, quietAt = -1;
                Run(ffmpeg, args, token, Progress(duration, progress), line => {
                    if (!line.StartsWith("[", StringComparison.Ordinal) ||
                        (!line.Contains("blackdetect") && !line.Contains("silencedetect"))) return;
                    foreach (Match match in Detection.Matches(line)) {
                        double t;
                        if (!double.TryParse(match.Groups[2].Value, NumberStyles.Float, Invariant, out t)) continue;
                        t = Math.Min(duration, Math.Max(0, t));
                        switch (match.Groups[1].Value) {
                            case "black_start": blackAt = t; break;
                            case "black_end":
                                if (blackAt >= 0 && t > blackAt) blacks.Add(new[] { blackAt, t });
                                blackAt = -1; break;
                            case "silence_start": quietAt = t; break;
                            case "silence_end":
                                if (quietAt >= 0 && t > quietAt) silences.Add(new[] { quietAt, t });
                                quietAt = -1; break;
                        }
                    }
                });
            }
            Validate();
            return J.Obj("black", blacks, "silence", silences);
        }

        internal object Render(object input, string folder, CancellationToken token, Action<int> progress) {
            Validate();
            token.ThrowIfCancellationRequested();
            double speed = Number(J.Get(input, "speed", 1), 0.5, 2);
            double volume = Number(J.Get(input, "volume", 1), 0, 2);
            var ranges = J.Arr(J.Get(input, "ranges"));
            if (ranges.Length < 1 || ranges.Length > 80) throw new ArgumentException("每次可保留 1 至 80 段视频。");

            // A concat list seeks to each interval in order. The filters discard keyframe preroll.
            var playlist = new StringBuilder("ffconcat version 1.0\n");
            var name = source.FullName.Replace('\\', '/').Replace("'", "'\\''");
            double total = 0;
            foreach (object range in ranges) {
                var pair = J.Arr(range);
                if (pair.Length != 2) throw new ArgumentException("保留区间格式错误。");
                double start = Number(pair[0], 0, duration);
                double end = Math.Min(duration, Number(pair[1], 0, duration + 0.001));
                if (end - start < 0.099999) throw new ArgumentException("每个保留区间至少需要 0.1 秒。");
                total += end - start;
                playlist.Append("file 'file:").Append(name).Append("'\ninpoint ").Append(Seconds(start))
                    .Append("\noutpoint ").Append(Seconds(end)).Append("\nduration ").Append(Seconds(end - start)).Append('\n');
            }
            var expected = total / speed;
            string suffix = Guid.NewGuid().ToString("N");
            string list = Path.Combine(Path.GetTempPath(), "xm-cut-" + suffix + ".ffconcat");
            string temp = Path.Combine(folder, ".xm-cut-" + suffix + ".mp4");
            string target = Path.Combine(folder, Path.GetFileNameWithoutExtension(source.Name) + "_剪辑_" +
                DateTime.Now.ToString("yyyyMMdd_HHmmss", Invariant) + "_" + suffix.Substring(0, 6) + ".mp4");
            try {
                using (var writer = new StreamWriter(new FileStream(list, FileMode.CreateNew, FileAccess.Write), new UTF8Encoding(false)))
                    writer.Write(playlist);
                var args = new List<string> { "-hide_banner", "-nostdin", "-loglevel", "error", "-n", "-nostats", "-progress", "pipe:1",
                    "-copyts", "-protocol_whitelist", "file", "-f", "concat", "-safe", "0", "-segment_time_metadata", "1", "-i", list,
                    "-map", "0:V:0", "-vf", "select=concatdec_select,settb=AVTB,setpts=(PTS-STARTPTS)/" + Seconds(speed) +
                    ",pad=ceil(iw/2)*2:ceil(ih/2)*2,format=yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18" };
                if (audio) args.AddRange(new[] { "-map", "0:a:0", "-af", "aselect=concatdec_select,aresample=async=1000:first_pts=0,atempo=" +
                    Seconds(speed) + ",volume=" + Seconds(volume) + ",apad", "-c:a", "aac", "-b:a", "192k" });
                args.AddRange(new[] { "-map_metadata", "-1", "-map_chapters", "-1", "-movflags", "+faststart", "-t", Seconds(expected), temp });
                Run(ffmpeg, args, token, Progress(expected, progress), null);
                var result = Probe(temp, token);
                var streams = J.Arr(J.Get(result, "streams"));
                var actual = Duration(result);
                if (!streams.Any(s => J.Str(s, "codec_type") == "video") ||
                    (audio && !streams.Any(s => J.Str(s, "codec_type") == "audio")) || Math.Abs(actual - expected) > 0.25)
                    throw new IOException("成片轨道或时长校验失败，未保存。请检查剪辑区间。");
                Validate();
                token.ThrowIfCancellationRequested();
                File.Move(temp, target);
                return J.Obj("path", target, "duration", actual);
            } finally {
                if (File.Exists(temp)) File.Delete(temp);
                if (File.Exists(list)) File.Delete(list);
            }
        }
    }

    internal sealed partial class StudioHost {
        private LocalCut currentCut;
        private string lastCutPath;
        private CancellationTokenSource localCutStop;
        private Task<object> localCutTask;
        private void CancelLocalCut() { if (localCutStop != null) localCutStop.Cancel(); }

        private async Task<object> LocalCutAction(string action, object input) {
            if (action == "cancel") { CancelLocalCut(); return true; }
            if (action == "reveal") {
                if (!File.Exists(lastCutPath)) throw new IOException("未找到上次生成的成片。");
                Process.Start(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe"), "/select," + J.Quote(lastCutPath));
                return true;
            }
            if (action != "pick" && action != "analyze" && action != "render") throw new ArgumentException("不支持此剪辑操作。");
            if (localCutStop != null) throw new InvalidOperationException("已有本地剪辑正在运行。");
            var cut = currentCut;
            if (action != "pick" && (cut == null || J.Str(input, "id") != cut.Id)) throw new InvalidOperationException("请重新选择视频。");
            var stop = localCutStop = new CancellationTokenSource();
            try {
                if (action == "pick") {
                    var files = ChooseFiles(VideoRepair.VideoFilter);
                    if (files.Length == 0) return null;
                    if (files.Length != 1) throw new IOException("请一次只选择一个视频。");
                    var ffmpeg = VideoRepair.FindTool("ffmpeg");
                    var probe = VideoRepair.FindTool("ffprobe");
                    if (ffmpeg == null || probe == null) throw new IOException("请先安装包含 ffprobe 的完整 FFmpeg，并重启剪辑台。");
                    localCutTask = Task.Run<object>(() => new LocalCut(files[0], ffmpeg, probe, stop.Token));
                    currentCut = (LocalCut)await localCutTask;
                    return currentCut.Metadata();
                }
                string folder = action == "render" ? ChooseFolder() : "";
                if (action == "render" && string.IsNullOrEmpty(folder)) return null;
                Action<int> progress = n => Ui(() => Emit("bos:local-cut-progress", J.Obj("id", cut.Id, "action", action, "percent", n)));
                localCutTask = Task.Run(() => action == "analyze" ? cut.Analyze(input, stop.Token, progress) : cut.Render(input, folder, stop.Token, progress));
                var result = await localCutTask;
                if (action == "render") lastCutPath = J.Str(result, "path");
                progress(100);
                return result;
            } catch (OperationCanceledException) { throw new OperationCanceledException("已停止本地剪辑。"); }
            finally { localCutTask = null; localCutStop = null; stop.Dispose(); }
        }
    }
}
