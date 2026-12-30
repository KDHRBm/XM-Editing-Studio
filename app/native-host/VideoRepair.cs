using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

namespace XM.Native {
    internal static class VideoRepair {
        private const string PortraitFilter = "scale=w='ceil(max(1080,1920*dar)/2)*2':h='ceil(max(1920,1080/dar)/2)*2':flags=lanczos,crop=1080:1920,setsar=1,format=yuv420p";
        private const string RepairCrf = "15";
        internal const string VideoFilter = "视频文件|*.mp4;*.mov;*.m4v";

        internal static string[] Inputs(string source, object files) {
            string value = source.Trim().Trim('"');
            if (value.Length > 0 && !Path.IsPathRooted(value)) throw new IOException("请输入视频或文件夹的完整路径。");
            var paths = value.Length > 0 ? Directory.Exists(value)
                ? Directory.EnumerateFiles(value)
                : new[] { value }
                : J.Arr(files).OfType<string>();
            var result = paths.Where(file => new[] { ".mp4", ".mov", ".m4v" }.Contains(Path.GetExtension(file), StringComparer.OrdinalIgnoreCase))
                .Select(Path.GetFullPath).Distinct(StringComparer.OrdinalIgnoreCase).OrderBy(file => file, StringComparer.OrdinalIgnoreCase).ToArray();
            if (result.Length == 0) throw new IOException("请选择 MP4、MOV 或 M4V 视频，或填写包含这些视频的文件夹。");
            return result;
        }

        internal static string FindTool(string name) {
            var search = (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator)
                .Select(path => path.Trim().Trim('"')).Where(Path.IsPathRooted);
            return search.Select(path => Path.Combine(path, name + ".exe")).FirstOrDefault(File.Exists);
        }

        private static string Run(string exe, CancellationToken token, params string[] arguments) {
            token.ThrowIfCancellationRequested();
            var start = new ProcessStartInfo(exe, string.Join(" ", arguments.Select(J.Quote))) {
                CreateNoWindow = true, UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = System.Text.Encoding.UTF8, StandardErrorEncoding = System.Text.Encoding.UTF8
            };
            using (var process = Process.Start(start)) {
                var output = process.StandardOutput.ReadToEndAsync();
                var errors = process.StandardError.ReadToEndAsync();
                using (token.Register(() => { try { if (!process.HasExited) process.Kill(); } catch (InvalidOperationException) {} catch (System.ComponentModel.Win32Exception) {} })) {
                    process.WaitForExit();
                    token.ThrowIfCancellationRequested();
                    if (process.ExitCode != 0) throw new IOException(errors.GetAwaiter().GetResult().Trim());
                    return output.GetAwaiter().GetResult();
                }
            }
        }

        private static object Probe(string probe, string file, CancellationToken token) {
            var info = J.Decode(Run(probe, token, "-v", "error", "-select_streams", "v:0", "-show_entries",
                "stream=width,height,sample_aspect_ratio:stream_side_data=rotation", "-of", "json", file));
            var stream = J.Arr(J.Get(info, "streams")).FirstOrDefault();
            if (J.Num(stream, "width") <= 0 || J.Num(stream, "height") <= 0) throw new IOException("文件中找不到可读取的视频轨。");
            return stream;
        }

        internal static object ProcessFile(string file, string outputFolder, bool preview, string ffmpeg, string ffprobe, CancellationToken token) {
            var stream = Probe(ffprobe, file, token);
            double width = J.Num(stream, "width"), height = J.Num(stream, "height");
            double rotation = J.Arr(J.Get(stream, "side_data_list")).Select(side => J.Num(side, "rotation")).FirstOrDefault();
            string sar = J.Str(stream, "sample_aspect_ratio");
            bool square = sar == "1:1" || sar == "N/A" || sar == "0:1" || sar.Length == 0;
            bool upright = rotation % 360 == 0;
            bool copy = upright && square && width == 1080 && height == 1920;
            bool crop = upright && square && width == 1080 && height > 1920;
            string output = Path.GetFullPath(Path.Combine(outputFolder.Length == 0 ? Path.Combine(Path.GetDirectoryName(file), "_1080x1920") : outputFolder,
                Path.GetFileNameWithoutExtension(file) + "_1080x1920.mp4"));
            string size = width + " × " + height;
            if (copy) return J.Obj("file", file, "size", size, "status", "skip", "detail", "已是标准画幅");
            if (File.Exists(output)) return J.Obj("file", file, "size", size, "status", "skip", "detail", "同名输出已存在", "output", output);
            string detail = crop ? "居中裁切 · 原画面尺寸" : "等比覆盖 · 居中裁切";
            bool quarterTurn = Math.Abs(rotation % 180) == 90;
            double frameWidth = quarterTurn ? height : width;
            double frameHeight = quarterTurn ? width : height;
            if (Math.Max(1080 / frameWidth, 1920 / frameHeight) >= 1.5)
                detail += " · 源片分辨率较低，放大无法恢复细节";
            if (preview) return J.Obj("file", file, "size", size, "status", "preview", "detail", detail, "output", output);
            string filter = crop ? "crop=1080:1920:0:" + ((int)height - 1920) / 2 + ":exact=1,setsar=1,format=yuv420p" : PortraitFilter;
            Directory.CreateDirectory(Path.GetDirectoryName(output));
            string temp = Path.Combine(Path.GetDirectoryName(output), ".xm-repair-" + Guid.NewGuid().ToString("N") + ".mp4");
            try {
                Run(ffmpeg, token, "-hide_banner", "-nostdin", "-loglevel", "error", "-n", "-i", file, "-map", "0:v:0", "-map", "0:a?",
                    "-vf", filter, "-c:v", "libx264", "-preset", "medium", "-crf", RepairCrf, "-c:a", "copy", "-movflags", "+faststart", temp);
                var fixedStream = Probe(ffprobe, temp, token);
                if (J.Num(fixedStream, "width") != 1080 || J.Num(fixedStream, "height") != 1920 || J.Str(fixedStream, "sample_aspect_ratio") != "1:1")
                    throw new IOException("输出画幅校验失败。");
                token.ThrowIfCancellationRequested();
                File.Move(temp, output);
            } finally { if (File.Exists(temp)) File.Delete(temp); }
            return J.Obj("file", file, "size", size, "status", "done", "detail", detail, "output", output);
        }
    }

    internal sealed partial class StudioHost {
        private CancellationTokenSource videoRepairStop;
        private Task<object> videoRepairTask;
        private object videoRepairState = J.Obj("rows", new object[0]);

        private async Task<object> VideoRepairAction(string action, object input) {
            if (action == "status") return videoRepairState;
            if (action == "stop") { CancelVideoRepair(); return videoRepairState; }
            if (action != "preview" && action != "run") throw new ArgumentException("无效的视频修复操作。");
            if (videoRepairStop != null) throw new InvalidOperationException("已有视频修复任务正在运行。");
            string ffprobe = VideoRepair.FindTool("ffprobe"), ffmpeg = VideoRepair.FindTool("ffmpeg");
            if (ffprobe == null || (action == "run" && ffmpeg == null)) throw new IOException("缺少 FFmpeg 或 ffprobe。请安装完整 FFmpeg，再重启剪辑台。");
            var files = await Task.Run(() => VideoRepair.Inputs(J.Str(input, "source"), J.Get(input, "files")));
            if (videoRepairStop != null) throw new InvalidOperationException("已有视频修复任务正在运行。");
            string output = J.Str(input, "output").Trim().Trim('"');
            if (output.Length > 0 && !Path.IsPathRooted(output)) throw new IOException("请输入输出文件夹的完整路径。");
            var stop = videoRepairStop = new CancellationTokenSource();
            videoRepairTask = RunVideoRepair(files, output, action == "preview", ffmpeg, ffprobe, stop.Token);
            try { return await videoRepairTask; }
            finally { videoRepairStop = null; videoRepairTask = null; stop.Dispose(); }
        }

        private async Task<object> RunVideoRepair(string[] files, string output, bool preview, string ffmpeg, string ffprobe, CancellationToken token) {
            var rows = new System.Collections.Generic.List<object>();
            foreach (string file in files) {
                if (token.IsCancellationRequested) break;
                PublishVideoRepair(rows.ToArray(), files.Length, Path.GetFileName(file), true, false);
                try {
                    rows.Add(await Task.Run(() => VideoRepair.ProcessFile(file, output, preview, ffmpeg, ffprobe, token)));
                } catch (OperationCanceledException) { break; }
                catch (Exception error) {
                    string reason = error.Message.Trim();
                    rows.Add(J.Obj("file", file, "status", "failed", "detail", reason.Length > 500 ? reason.Substring(reason.Length - 500) : reason));
                }
            }
            return PublishVideoRepair(rows.ToArray(), files.Length, "", false, token.IsCancellationRequested);
        }

        private object PublishVideoRepair(object[] rows, int total, string file, bool running, bool stopped) {
            videoRepairState = J.Obj("rows", rows, "total", total, "file", file, "running", running, "stopped", stopped);
            Emit("bos:video-repair-state", videoRepairState);
            if (PanelView != null) Emit("bos:video-repair-state", videoRepairState, PanelView);
            return videoRepairState;
        }

        private void CancelVideoRepair() { if (videoRepairStop != null) videoRepairStop.Cancel(); }
    }
}
