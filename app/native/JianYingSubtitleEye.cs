using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;

internal sealed partial class JianYingEngine
{
    private const string SubtitleEyeOpen = "hide_subtitles";
    private const string SubtitleEyeClosed = "subtitle_eye_closed";
    private Func<Rectangle, Bitmap> _captureSubtitleArea = CaptureArea;

    private sealed class SubtitleEyeReading
    {
        public readonly Point Point;
        public readonly bool Closed;
        public SubtitleEyeReading(Point point, bool closed) { Point = point; Closed = closed; }
    }

    private sealed class SubtitleEyePattern
    {
        private readonly double[] _pixels;
        private readonly double _variance;
        public readonly int Width, Height;
        public bool HasDetail { get { return _variance >= _pixels.Length * 24; } }

        public SubtitleEyePattern(double[,] image, Rectangle area)
        {
            Width = area.Width; Height = area.Height;
            _pixels = new double[Width * Height];
            double sum = 0;
            int index = 0;
            for (int y = area.Top; y < area.Bottom; y++)
                for (int x = area.Left; x < area.Right; x++)
                { double pixel = image[y, x]; _pixels[index++] = pixel; sum += pixel; }
            double mean = sum / _pixels.Length;
            for (int i = 0; i < _pixels.Length; i++)
            {
                _pixels[i] -= mean;
                _variance += _pixels[i] * _pixels[i];
            }
        }

        public double Score(double[,] scene, int x, int y)
        {
            double sum = 0, squares = 0, dot = 0;
            int index = 0;
            for (int row = y; row < y + Height; row++)
                for (int col = x; col < x + Width; col++)
                {
                    double pixel = scene[row, col];
                    sum += pixel; squares += pixel * pixel; dot += _pixels[index++] * pixel;
                }
            double variance = squares - sum * sum / _pixels.Length;
            return variance < _pixels.Length * 24 ? 0 : dot / Math.Sqrt(_variance * variance);
        }
    }

    private sealed class SubtitleEyeTemplate
    {
        public readonly SubtitleEyePattern Track, Open, Closed;
        public readonly int Left, Radius;
        public int Width { get { return Left + Radius + 1; } }
        public int Height { get { return Radius * 2 + 1; } }

        public SubtitleEyeTemplate(Bitmap before, Bitmap after)
        {
            Radius = before.Height / 2;
            Left = before.Width - Radius - 1;
            if (before.Size != after.Size || Radius < 4 || Radius > 32 || before.Height != Height || Left < Radius * 3 || Left > Radius * 10)
                throw new InvalidOperationException("字幕轨样本无效，请重新录制双版导出模板。");
            double[,] open = SubtitleEyePixels(before), closed = SubtitleEyePixels(after);
            var trackArea = new Rectangle(0, 0, Left - Radius, Height);
            var eyeArea = new Rectangle(trackArea.Width, 0, Height, Height);
            Track = new SubtitleEyePattern(open, trackArea);
            Open = new SubtitleEyePattern(open, eyeArea);
            Closed = new SubtitleEyePattern(closed, eyeArea);
            if (!Track.HasDetail || !Open.HasDetail || !Closed.HasDetail || Track.Score(closed, 0, 0) < .91 ||
                Open.Score(closed, trackArea.Width, 0) > .93)
                throw new InvalidOperationException("未录到同一条字幕轨的睁眼和闭眼。请确认字幕已经隐藏、轨道没有移动，再按 F8。");
        }
    }

    private static double[,] SubtitleEyePixels(Bitmap image)
    {
        var result = new double[image.Height, image.Width];
        for (int y = 0; y < image.Height; y++)
            for (int x = 0; x < image.Width; x++) result[y, x] = Grey(image.GetPixel(x, y));
        return result;
    }

    private static Rectangle SubtitleEyeSampleArea(Point eye, int[] frame)
    {
        int radius = Math.Max(4, (int)Math.Round(8 * frame[4] / 96.0));
        Rectangle editor = FrameRectangle(frame);
        int left = Math.Min(radius * 8, eye.X - Math.Max(editor.Left, System.Windows.Forms.SystemInformation.VirtualScreen.Left) - 4);
        var area = new Rectangle(eye.X - left, eye.Y - radius, left + radius + 1, 2 * radius + 1);
        if (left < radius * 3 || left > radius * 8 || !editor.Contains(area) || eye.Y < editor.Top + editor.Height * 2 / 5 ||
            eye.X > editor.Left + editor.Width / 5)
            throw new InvalidOperationException("请把鼠标放到时间轴左侧字幕轨的小眼睛中心。");
        return area;
    }

    private static Rectangle FrameRectangle(int[] frame)
    {
        return new Rectangle(frame[0], frame[1], frame[2], frame[3]);
    }

    private string RecordSubtitleEye(Point eye, int[] frame, string openSample)
    {
        using (Bitmap image = _captureSubtitleArea(SubtitleEyeSampleArea(eye, frame)))
        using (var output = new MemoryStream())
        {
            if (openSample == null)
            {
                var pixels = SubtitleEyePixels(image);
                int size = image.Height;
                if (!new SubtitleEyePattern(pixels, new Rectangle(image.Width - size, 0, size, size)).HasDetail)
                    throw new InvalidOperationException("请把鼠标放在已显示字幕的小眼睛上。");
            }
            else
            {
                using (var input = new MemoryStream(Convert.FromBase64String(openSample)))
                using (var before = new Bitmap(input)) new SubtitleEyeTemplate(before, image);
            }
            image.Save(output, ImageFormat.Png);
            return Convert.ToBase64String(output.ToArray());
        }
    }

    private SubtitleEyeTemplate LoadSubtitleEyeTemplate()
    {
        string open, closed;
        if (!_buttonImages.TryGetValue(SubtitleEyeOpen, out open) || !_buttonImages.TryGetValue(SubtitleEyeClosed, out closed))
            throw new InvalidOperationException("旧双版模板缺少字幕轨的闭眼样本。请重新录制一次，第 4 步录睁眼，第 5 步会自动保存闭眼图像。");
        using (var a = new MemoryStream(Convert.FromBase64String(open)))
        using (var b = new MemoryStream(Convert.FromBase64String(closed)))
        using (var before = new Bitmap(a))
        using (var after = new Bitmap(b)) return new SubtitleEyeTemplate(before, after);
    }

    private static SubtitleEyeReading FindSubtitleEye(Bitmap image, SubtitleEyeTemplate template)
    {
        if (image.Width < template.Width || image.Height < template.Height) return null;
        double[,] scene = SubtitleEyePixels(image);
        // Search the eye column over the left timeline. A second matching row makes the target ambiguous.
        var best = Point.Empty;
        double bestScore = 0;
        int top = image.Height, bottom = -1;
        for (int y = 0; y <= image.Height - template.Height; y++)
        {
            for (int x = 0; x <= image.Width - template.Width; x++)
            {
                double score = template.Track.Score(scene, x, y);
                if (score < .91) continue;
                top = Math.Min(top, y); bottom = y;
                if (bottom - top >= template.Radius) return null;
                if (score > bestScore) { best = new Point(x, y); bestScore = score; }
            }
        }
        if (bestScore == 0) return null;
        int eyeX = best.X + template.Track.Width;
        double open = template.Open.Score(scene, eyeX, best.Y), closed = template.Closed.Score(scene, eyeX, best.Y);
        if (Math.Max(open, closed) < .88 || Math.Abs(open - closed) < .06) return null;
        return new SubtitleEyeReading(new Point(best.X + template.Left, best.Y + template.Radius), closed > open);
    }

    private SubtitleEyeReading ReadSubtitleEye(Dictionary<string, int[]> coords, SubtitleEyeTemplate template)
    {
        Point expected;
        if (!TryResolveButton(SubtitleEyeOpen, coords, out expected)) return null;
        IntPtr editor = NativeWin32.GetAncestor(NativeWin32.GetForegroundWindow(), 2);
        var frame = FrameRectangle(_lastButtonFrame);
        int top = Math.Min(frame.Top + frame.Height * 2 / 5, expected.Y - template.Radius);
        var area = new Rectangle(expected.X - template.Left - template.Radius, top, template.Width + template.Radius * 2, frame.Bottom - top);
        area.Intersect(frame);
        area.Intersect(System.Windows.Forms.SystemInformation.VirtualScreen);
        if (area.Width < template.Width || area.Height < template.Height) return null;
        using (Bitmap image = _captureSubtitleArea(area))
        {
            var match = FindSubtitleEye(image, template);
            if (match == null) return null;
            var eye = new Point(area.Left + match.Point.X, area.Top + match.Point.Y);
            IntPtr owner = NativeWin32.WindowFromPoint(new NativeWin32.POINT { X = eye.X, Y = eye.Y });
            return NativeWin32.GetAncestor(owner, 2) == editor ? new SubtitleEyeReading(eye, match.Closed) : null;
        }
    }

    private SubtitleEyeReading WaitForSubtitleEye(bool? closed, Dictionary<string, int[]> coords, SubtitleEyeTemplate template, int gen)
    {
        Point recorded;
        if (TryResolveButton(SubtitleEyeOpen, coords, out recorded)) AvoidExportTarget(recorded, gen);
        SubtitleEyeReading previous = null;
        for (int n = 0; n < 20; n++)
        {
            CheckInterrupted(gen);
            var match = ReadSubtitleEye(coords, template);
            if (match != null && (!closed.HasValue || match.Closed == closed.Value) &&
                previous != null && match.Point == previous.Point && match.Closed == previous.Closed) return match;
            previous = match;
            InterruptibleWait(.3, gen);
        }
        throw new ExportRetryableException(closed == true
            ? "无法确认字幕轨的小眼睛已关闭，无字幕版尚未导出。请检查左侧字幕轨，再点击重试。"
            : closed == false ? "无法确认字幕轨可见，请让唯一匹配的字幕轨保持睁眼，再点击重试。"
            : "无法在时间轴左侧唯一定位字幕轨和小眼睛，请检查遮挡或重复的文字轨，再点击重试。");
    }

    private void HideSubtitleEye(Dictionary<string, int[]> coords, int gen)
    {
        var template = LoadSubtitleEyeTemplate();
        var match = WaitForSubtitleEye(null, coords, template, gen);
        if (match.Closed) return;
        AvoidExportTarget(match.Point, gen);
        SafeClick(match.Point.X, match.Point.Y, gen, () => {
            var current = ReadSubtitleEye(coords, template);
            if (current == null || current.Point != match.Point || current.Closed)
                throw new ExportRetryableException("字幕眼睛的状态或位置已变化，正在重新核对。");
        });
    }
}
