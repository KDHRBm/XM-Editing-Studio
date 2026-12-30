using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;
using XM.Native;

// Build with the native host sources and /main:BatchScoreTests. Only synthetic signals are used.
internal static class BatchScoreTests {
    static void Require(bool value, string message) { if (!value) throw new Exception(message); }
    static void Reject<T>(Action call) where T : Exception {
        try { call(); } catch (T) { return; }
        throw new Exception("Expected " + typeof(T).Name);
    }
    static object Part(string id, double a, double b) { return J.Obj("libraryId",id,"start",a,"end",b); }
    static BatchScore Score(params object[] parts) {
        return new BatchScore(J.Decode(J.Encode(J.Obj("volume", 0.5, "fade", 0.1, "segments", parts))));
    }
    static void Fixture(string tool, string file) {
        var args = new[] { "-nostdin","-v","error","-n","-f","lavfi","-i","aevalsrc=0.25|0.25:s=44100:d=0.23",file };
        using (var proc = Process.Start(new ProcessStartInfo(tool, string.Join(" ", args.Select(J.Quote))) {
            UseShellExecute=false, CreateNoWindow=true
        })) {
            proc.WaitForExit();
            Require(proc.ExitCode == 0, "Synthetic audio creation failed");
        }
    }
    static int Sample(byte[] bytes, double t) { return BitConverter.ToInt16(bytes, 44 + (int)Math.Round(t*48000)*4); }

    static void Main() {
        string tool = VideoRepair.FindTool("ffmpeg");
        string root = Path.Combine(Path.GetTempPath(), "xm-score-test-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try {
            string file = Path.Combine(root, "片 段 '1'.wav");
            Fixture(tool,file);
            var token = CancellationToken.None;
            var score = Score(Part("A",0,1.003), Part("",1.003,1.414), Part("B",1.414,1.520));
            Func<string,string> resolve = id => file;
            int progress = -1;
            var result = score.Render(tool,root,"配乐",resolve,token,n=>{Require(n>progress,"Progress order"); progress=n;});
            string path = J.Str(result,"path");
            var bytes = File.ReadAllBytes(path);
            Require(bytes.Length == 44 + 4 * (int)(48000 * 1.52) && progress == 99,"Length or progress");
            Require(BitConverter.ToUInt32(bytes,40) == bytes.Length-44 && BitConverter.ToInt32(bytes,24)==48000,"WAV header");
            Require(Math.Abs(Sample(bytes,0))<5 && Math.Abs(Sample(bytes,0.05)-2048)<8,"Fade-in");
            Require(Math.Abs(Sample(bytes,0.873)-4096)<8,"Loop or volume");
            Require(Math.Abs(Sample(bytes,0.953)-2048)<8,"Fade-out");
            Require(Enumerable.Range(48144,19728).All(index=>BitConverter.ToInt32(bytes,44+4*index)==0),"Gap is not silent");
            Require(Math.Abs(Sample(bytes,1.467)-4096)<8 && Sample(bytes,1.519)<120,"Short track fade");
            var second = score.Render(tool,root,"配乐",resolve,token,null);
            Require(J.Str(second,"path") != path && File.ReadAllBytes(path).SequenceEqual(bytes),"Overwritten");
            Reject<ArgumentException>(()=>Score(Part("",0,1)));
            Reject<ArgumentException>(()=>Score(Part("A",0,2),Part("B",1,3)));
            Reject<ArgumentException>(()=>Score(Part("A",0,1),Part("B",2,3)));
            Reject<ArgumentException>(()=>Score(Part("A",0,14401)));
            Reject<ArgumentException>(()=>Score(Enumerable.Range(0,11).Select(n=>Part("A",n,n+1)).ToArray()));
            Reject<ArgumentException>(()=>Score(J.Obj("start",0,"end",1,"filePath",file)));
            Reject<IOException>(()=>score.Render(tool,root,"missing",id=>id=="B"?Path.Combine(root,"missing.wav"):file,token,null));
            using (var stop = new CancellationTokenSource()) {
                Reject<OperationCanceledException>(()=>score.Render(tool,root,"stop",resolve,stop.Token,n=>stop.Cancel()));
            }
            Require(Directory.GetFiles(root).Length==3,"Incomplete output left behind");
            foreach (string suffix in new [] {"mp3","m4a","flac"}) {
                string compressed = Path.Combine(root,"signal." + suffix);
                Fixture(tool,compressed);
                var rendered = score.Render(tool,root,"test",id=>compressed,token,null);
                var data = File.ReadAllBytes(J.Str(rendered,"path"));
                Require(data.Length==bytes.Length && Math.Abs(Sample(data,0.873)) > 100, "Loop " + suffix);
            }
            Console.WriteLine("BatchScore OK: verified 72960 sample frames, loop, gain, fades, silent gap, cancellation, missing source and validation.");
        } finally {
            foreach (var path in Directory.GetFiles(root)) File.Delete(path);
            Directory.Delete(root);
        }
    }
}
