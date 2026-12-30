using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace XM.Native {
    internal sealed class BatchScore {
        const int Rate = 48000, FrameBytes = 4;
        readonly double volume, fade;
        readonly string[] ids;
        readonly int[] boundaries;

        static double Number(object data, string key, double min, double max) {
            object value = J.Get(data, key);
            if (!(value is double || value is int || value is long || value is decimal))
                throw new ArgumentException("配乐参数缺失或格式不正确。");
            var n = Convert.ToDouble(value, CultureInfo.InvariantCulture);
            if (double.IsNaN(n) || n < min || n > max) throw new ArgumentException("配乐参数超出范围。");
            return n;
        }

        public BatchScore(object input) {
            volume = Number(input, "volume", 0.01, 1);
            fade = Number(input, "fade", 0, 5);
            var segments = J.Arr(J.Get(input, "segments"));
            if (segments.Length < 1 || segments.Length > 10) throw new ArgumentException("每次可制作 1 至 10 段配乐。");
            ids = new string[segments.Length];
            boundaries = new int[segments.Length + 1];
            // Round absolute positions once so segment durations never accumulate drift.
            for (int k = 0; k < segments.Length; k++) {
                var item = segments[k];
                int start = (int)Math.Round(Number(item, "start", 0, 14400) * Rate);
                int end = (int)Math.Round(Number(item, "end", 0, 14400) * Rate);
                if (start != boundaries[k] || end <= start)
                    throw new ArgumentException("请从 0 秒开始，按顺序设置连续的配乐区间。");
                boundaries[k + 1] = end;
                ids[k] = J.Get(item, "libraryId") as string;
                if (ids[k] == null || ids[k].Length > 128) throw new ArgumentException("配乐曲目标识无效。");
            }
            if (!ids.Any(id => id.Length > 0)) throw new ArgumentException("请至少选择一首配乐。");
        }

        // PCM stereo 16-bit. Even the four-hour limit fits in a standard RIFF chunk.
        static void Header(Stream stream, uint size) {
            using (var writer = new BinaryWriter(stream, Encoding.ASCII, true)) {
                writer.Write(Encoding.ASCII.GetBytes("RIFF"));
                writer.Write(size + 36u);
                writer.Write(Encoding.ASCII.GetBytes("WAVEfmt "));
                writer.Write(16);
                writer.Write((short)1);
                writer.Write((short)2);
                writer.Write(Rate);
                writer.Write(Rate * FrameBytes);
                writer.Write((short)FrameBytes);
                writer.Write((short)16);
                writer.Write(Encoding.ASCII.GetBytes("data"));
                writer.Write(size);
            }
        }

        static void Stop(Process process) {
            try { if (!process.HasExited) process.Kill(); }
            catch (InvalidOperationException) { }
            catch (System.ComponentModel.Win32Exception) { }
        }

        void Decode(string tool, string source, int frames, CancellationToken token, Action<byte[], int> write) {
            var edge = Math.Min((int)Math.Round(fade * Rate), frames / 2);
            var filter = "aresample=48000,atrim=end_sample=" + frames + ",asetpts=N/SR/TB,volume=" +
                volume.ToString("0.######", CultureInfo.InvariantCulture);
            if (edge > 0) filter += ",afade=t=in:ss=0:ns=" + edge + ",afade=t=out:ss=" + (frames - edge) + ":ns=" + edge;
            var args = new [] { "-nostdin", "-v", "error", "-xerror", "-stream_loop", "-1", "-protocol_whitelist", "file",
                "-i", source, "-map", "0:a:0", "-af", filter, "-ac", "2", "-ar", "48000", "-f", "s16le", "pipe:1" };
            var info = new ProcessStartInfo(tool, string.Join(" ", args.Select(J.Quote))) {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true
            };
            using (var process = Process.Start(info))
            using (token.Register(() => Stop(process)))
            using (var watchdog = new Timer(state => Stop(process), null, 90000, Timeout.Infinite)) {
                try {
                    process.BeginErrorReadLine();
                    var output = process.StandardOutput.BaseStream;
                    var buffer = new byte[65536];
                    long remaining = (long)frames * FrameBytes;
                    int read;
                    while ((read = output.Read(buffer, 0, buffer.Length)) > 0) {
                        watchdog.Change(90000, Timeout.Infinite);
                        token.ThrowIfCancellationRequested();
                        remaining -= read;
                        if (remaining < 0) throw new IOException("合成长度超出区间。");
                        write(buffer, read);
                    }
                    process.WaitForExit();
                    token.ThrowIfCancellationRequested();
                    if (process.ExitCode != 0 || remaining != 0)
                        throw new IOException("解码失败或曲库连接中断，请检查音频和网络。");
                } finally { Stop(process); }
            }
        }

        public object Render(string tool, string folder, string stem, Func<string, string> resolve, CancellationToken token, Action<int> notify) {
            string suffix = Guid.NewGuid().ToString("N");
            string temp = J.Under(folder, ".xm-score-" + suffix + ".tmp");
            string result = J.Under(folder, stem + "_配乐_" + DateTime.Now.ToString("yyyyMMdd_HHmmss", CultureInfo.InvariantCulture)
                + "_" + suffix.Substring(0, 6) + ".wav");
            long total = (long)boundaries.Last() * FrameBytes;
            bool created = false;
            try {
                using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
                    created = true;
                    Header(stream, checked((uint)total));
                    int previous = -1;
                    Action<byte[], int> write = (data, bytes) => {
                        token.ThrowIfCancellationRequested();
                        stream.Write(data, 0, bytes);
                        int progress = Math.Min(99, (int)((stream.Position - 44) * 100 / total));
                        if (notify != null && progress > previous) { previous = progress; notify(progress); }
                    };
                    var zeros = new byte[65536];
                    for (int k = 0; k < ids.Length; k++) {
                        token.ThrowIfCancellationRequested();
                        int frames = boundaries[k+1] - boundaries[k];
                        try {
                            if (ids[k].Length == 0) {
                                for (long left = (long)frames * FrameBytes; left > 0; left -= zeros.Length)
                                    write(zeros, (int)Math.Min(zeros.Length, left));
                            } else {
                                var path = resolve(ids[k]);
                                token.ThrowIfCancellationRequested();
                                Decode(tool, path, frames, token, write);
                                if (resolve(ids[k]) != path) throw new IOException("曲库已变化，请重新选择。");
                            }
                        } catch (OperationCanceledException) { throw; }
                        catch (Exception e) {
                            token.ThrowIfCancellationRequested();
                            throw new IOException("第 " + (k + 1) + " 段配乐失败。" + e.Message, e);
                        }
                    }
                    if (stream.Position != 44 + total) throw new IOException("配乐音轨长度校验失败。");
                }
                token.ThrowIfCancellationRequested();
                File.Move(temp, result);
                created = false;
                return J.Obj("path", result, "duration", boundaries.Last() / (double)Rate);
            } finally { if (created && File.Exists(temp)) File.Delete(temp); }
        }
    }

    internal sealed partial class StudioHost {
        private CancellationTokenSource batchScoreStop;
        private Task<object> batchScoreTask;
        private string lastScorePath;
        private void CancelBatchScore() { if (batchScoreStop != null) batchScoreStop.Cancel(); }

        private async Task<object> BatchScoreAction(string action, object input) {
            if (action == "cancel") { CancelBatchScore(); return true; }
            if (action == "reveal") {
                if (!File.Exists(lastScorePath)) throw new IOException("找不到上次生成的配乐音轨。");
                Process.Start(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe"), "/select," + J.Quote(lastScorePath));
                return true;
            }
            if (action != "render") throw new ArgumentException("不支持此配乐操作。");
            if (batchScoreStop != null) throw new InvalidOperationException("已有整集配乐正在生成。");
            var score = new BatchScore(input);
            var ffmpeg = VideoRepair.FindTool("ffmpeg");
            if (ffmpeg == null) throw new IOException("未找到 FFmpeg，请安装后重启剪辑台。");
            var stop = batchScoreStop = new CancellationTokenSource();
            try {
                var folder = ChooseFolder();
                if (string.IsNullOrEmpty(folder)) return null;
                var title = SafeName(J.Str(input, "title"));
                await libraryCacheOpening;
                stop.Token.ThrowIfCancellationRequested();
                Action<int> progress = n => Ui(() => Emit("bos:batch-score-progress", J.Obj("percent", n)));
                batchScoreTask = Task.Run(() => {
                    ValidatePathChain(folder);
                    return score.Render(ffmpeg, folder, title, ResolveTrack, stop.Token, progress);
                });
                var result = await batchScoreTask;
                lastScorePath = J.Str(result, "path");
                progress(100);
                return result;
            } catch (OperationCanceledException) { return null; }
            finally { batchScoreTask = null; batchScoreStop = null; stop.Dispose(); }
        }
    }
}
