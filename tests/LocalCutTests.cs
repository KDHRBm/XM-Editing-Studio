using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;
using XM.Native;

// Compile against the native host sources with /main:LocalCutTests, then run with FFmpeg and ffprobe on PATH.
internal static class LocalCutTests {
    static readonly string ffmpeg = VideoRepair.FindTool("ffmpeg");
    static readonly string ffprobe = VideoRepair.FindTool("ffprobe");
    static readonly CancellationToken token = CancellationToken.None;

    static void Require(bool ok, string message) { if (!ok) throw new Exception(message); }

    static void Fixture(string file, bool audio) {
        var args = new[] { "-nostdin", "-v", "error", "-n", "-f", "lavfi", "-i",
            "color=white:size=320x180:rate=30:duration=6,drawbox=0:0:iw:ih:color=black:t=fill:enable='between(t,1,1.99)'" };
        if (audio) args = args.Concat(new[] { "-f", "lavfi", "-i",
            "anoisesrc=d=6:r=48000:a=0.4:seed=17,volume=0:enable='between(t,1,1.99)'", "-c:a", "aac" }).ToArray();
        using (var process = Process.Start(new ProcessStartInfo(ffmpeg, string.Join(" ", args.Concat(new[] { "-c:v", "libx264", file }).Select(J.Quote))) {
            UseShellExecute = false, CreateNoWindow = true
        })) {
            process.WaitForExit();
            Require(process.ExitCode == 0, "Unable to create synthetic test clip.");
        }
    }

    static void Near(object data, string key, double start, double end) {
        var ranges = J.Arr(J.Get(data, key));
        Require(ranges.Length == 1, "Expected one range: " + J.Encode(data));
        var pair = J.Arr(ranges[0]);
        Require(Math.Abs((double)pair[0] - start) < 0.09 && Math.Abs((double)pair[1] - end) < 0.09, "Out of sync: " + J.Encode(data));
    }

    static void Reject<T>(Action action) where T : Exception {
        try { action(); } catch (T) { return; }
        throw new Exception("Expected " + typeof(T).Name);
    }

    static void Main() {
        var root = Path.Combine(Path.GetTempPath(), "xm-local-cut-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try {
            var source = Path.Combine(root, "有声 '源片' 1.mp4");
            Fixture(source, true);
            var bytes = File.ReadAllBytes(source);
            var video = new LocalCut(source, ffmpeg, ffprobe, token);
            var meta = video.Metadata();
            Require(J.Bool(meta, "hasAudio") && J.Num(meta, "width") == 320 && Math.Abs(J.Num(meta, "duration") - 6) < 0.05, J.Encode(meta));
            var scan = J.Obj("black", true, "silence", true, "minSilence", 0.5);
            int progress = -1;
            var regions = video.Analyze(scan, token, n => progress = n);
            Require(progress >= 0, "No analysis progress");
            Near(regions, "black", 1, 2);
            Near(regions, "silence", 1, 2);
            var plan = J.Decode(@"{""ranges"":[[3,4],[0,2.5],[4.5,5.5]],""speed"":1.25,""volume"":0.7}");
            progress = -1;
            var output = video.Render(plan, root, token, n => progress = n);
            Require(progress >= 0 && Math.Abs(J.Num(output, "duration") - 3.6) < 0.08, J.Encode(output));
            var rendered = new LocalCut(J.Str(output, "path"), ffmpeg, ffprobe, token);
            var cuts = rendered.Analyze(scan, token, null);
            Near(cuts, "black", 1.6, 2.4);
            Near(cuts, "silence", 1.6, 2.4);

            var silent = Path.Combine(root, "silent.mp4");
            Fixture(silent, false);
            var noAudio = new LocalCut(silent, ffmpeg, ffprobe, token);
            Require(!J.Bool(noAudio.Metadata(), "hasAudio"), "Unexpected audio");
            var slow = noAudio.Render(J.Obj("ranges", new[] { new[] { 0.5, 2.5 } }, "speed", 0.5), root, token, null);
            Require(Math.Abs(J.Num(slow, "duration") - 4) < 0.09, J.Encode(slow));
            Reject<IOException>(() => noAudio.Analyze(scan, token, null));
            Reject<ArgumentException>(() => video.Render(J.Obj("ranges", new[] { new[] { 0.0, 7.0 } }), root, token, null));
            Reject<ArgumentException>(() => video.Render(J.Obj("ranges", Enumerable.Repeat(new[] { 0.0, 1.0 }, 81).ToArray()), root, token, null));
            Reject<ArgumentException>(() => video.Render(J.Obj("ranges", new[] { new[] { 1.0, 2.0 } }, "speed", "1;evil"), root, token, null));
            using (var stop = new CancellationTokenSource()) {
                Reject<OperationCanceledException>(() => video.Render(plan, root, stop.Token, n => stop.Cancel()));
            }
            Require(Directory.GetFiles(root).Length == 4, "Unexpected temporary file or extra output");
            var many = J.Obj("ranges", Enumerable.Repeat(new[] { 0.4, 0.6 }, 80).ToArray(), "speed", 2, "volume", 0);
            var muted = video.Render(many, root, token, null);
            Require(Math.Abs(J.Num(muted, "duration") - 8) < 0.09, "Incorrect many-cut duration");
            var mutedVideo = new LocalCut(J.Str(muted, "path"), ffmpeg, ffprobe, token);
            Near(mutedVideo.Analyze(J.Obj("silence", true), token, null), "silence", 0, 8);
            Require(File.ReadAllBytes(source).SequenceEqual(bytes), "Source file changed");
            File.SetLastWriteTimeUtc(source, DateTime.UtcNow.AddMinutes(-2));
            Reject<IOException>(() => video.Render(plan, root, token, null));
            Console.WriteLine("Local cut passed. Input: " + J.Encode(regions) + " after reordering and speeding up: " + J.Encode(cuts));
        } finally {
            foreach (var file in Directory.GetFiles(root)) File.Delete(file);
            Directory.Delete(root);
        }
    }
}
