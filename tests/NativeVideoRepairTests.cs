using System;
using System.IO;
using System.Threading;

namespace XM.Native {
    internal sealed partial class StudioHost {
        private object PanelView;
        private void Emit(string name, object value, object view = null) {}

        public static void Main(string[] args) {
            Console.OutputEncoding = new System.Text.UTF8Encoding(false);
            string ffmpeg = VideoRepair.FindTool("ffmpeg"), ffprobe = VideoRepair.FindTool("ffprobe");
            if (ffmpeg == null || ffprobe == null) throw new InvalidOperationException("Missing local test tools.");
            var files = VideoRepair.Inputs(args[0], null);
            foreach (var file in files) {
                Console.WriteLine(J.Encode(VideoRepair.ProcessFile(file, "", args[1] == "preview", ffmpeg, ffprobe, CancellationToken.None)));
            }
        }
    }
}
