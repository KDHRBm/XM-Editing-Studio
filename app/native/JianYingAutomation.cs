using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;

internal sealed partial class JianYingEngine
{
    private sealed class ExportRetryableException : InvalidOperationException
    {
        public ExportRetryableException(string message) : base(message) { }
    }
    private sealed class ExportCursor
    {
        public int Index, Step;
        public string Mode, Template;
        public object Scope;
        public List<Tuple<int, int, string>> Drafts;
    }
    private ExportCursor _failedExport;

    // Keep every irreversible click separate from its subsequent wait/verification.
    // In particular, retrying after hide_subtitles must never toggle the track again.
    private static readonly string[] DualExportSteps = {
        "open_draft", "check_visible", "export_first", "confirm_first",
        "wait_first", "close_first", "hide_subtitles", "check_hidden",
        "export_clean", "confirm_clean", "wait_background", "return_home", "verify_home"
    };
    private static readonly string[] DualWaitExportSteps = {
        "open_draft", "check_visible", "export_first", "confirm_first",
        "wait_first", "close_first", "hide_subtitles", "check_hidden",
        "export_clean", "confirm_clean", "wait_clean", "close_clean", "close_draft", "verify_home"
    };
    private static string[] DualStepsForMode(string mode) { return mode == "dual_wait_close" ? DualWaitExportSteps : DualExportSteps; }
    private static bool IsEditorExportStep(string step) { return step == "export" || step == "export_clean"; }

    private void RunDualExportStep(string step, string mode, Tuple<int, int, string> draft,
        Dictionary<string, int[]> coords, Dictionary<string, double> waits, int gen)
    {
        switch (step) {
            case "open_draft":
                ExportPhase("成片 1/2：打开草稿 · " + draft.Item3);
                Point p = ResolveDraftPoint(draft, gen);
                SafeClick(p.X, p.Y, gen, () => {
                    if (_homeWindow() != _draftScope.Window || TranslateHomePoint(new Point(draft.Item1, draft.Item2), _homeFrame(_draftScope.Window)) != p)
                        throw new ExportRetryableException("剪映首页在点击前发生切换，请返回原首页。");
                });
                InterruptibleWait(waits["open_draft"], gen); break;
            case "check_visible":
                ExportPhase("成片 1/2：核对字幕轨道可见");
                WaitForSubtitleEye(false, coords, LoadSubtitleEyeTemplate(), gen); break;
            case "export_first": case "export_clean":
                ExportPhase(step == "export_first" ? "成片 1/2：打开导出窗口" : "无字幕版 2/2：打开导出窗口");
                string exportKey = step == "export_first" ? "export" : "export_clean";
                bool clean = step == "export_clean";
                var subtitleTemplate = LoadSubtitleEyeTemplate();
                ClickButton(exportKey, coords, gen, () => {
                    var eye = ReadSubtitleEye(coords, subtitleTemplate);
                    if (eye == null || eye.Closed != clean)
                        throw new ExportRetryableException("导出前无法确认字幕轨状态，请检查字幕轨的小眼睛后重试。");
                });
                InterruptibleWait(waits[exportKey], gen); break;
            case "confirm_first": case "confirm_clean":
                ExportPhase(step == "confirm_first" ? "成片 1/2：确认导出" : "无字幕版 2/2：确认导出");
                ClickButton(step == "confirm_first" ? "confirm" : "confirm_clean", coords, gen); break;
            case "wait_first":
                ExportPhase("成片 1/2：等待渲染完成");
                InterruptibleWait(waits["confirm"], gen); WaitExportDone("wait_close", coords, gen); break;
            case "close_first":
                ExportPhase("成片 1/2 已完成：关闭导出界面");
                ClickButton("close_btn", coords, gen); break;
            case "hide_subtitles":
                ExportPhase("无字幕版 2/2：隐藏字幕轨道（仅点击一次）");
                InterruptibleWait(waits["close_btn"], gen);
                HideSubtitleEye(coords, gen); break;
            case "check_hidden":
                ExportPhase("无字幕版 2/2：核对字幕隐藏状态");
                InterruptibleWait(waits["hide_subtitles"], gen);
                WaitForSubtitleEye(true, coords, LoadSubtitleEyeTemplate(), gen); break;
            case "wait_background":
                ExportPhase("无字幕版 2/2：等待收起至首页按钮");
                InterruptibleWait(waits["confirm_clean"], gen); WaitExportDone("return_home", coords, gen); break;
            case "wait_clean":
                ExportPhase("无字幕版 2/2：等待渲染完成，完成后关闭草稿");
                InterruptibleWait(waits["confirm_clean"], gen); WaitExportDone("dual_wait_close", coords, gen); break;
            case "close_clean":
                ExportPhase("两版均已完成：关闭无字幕版导出界面");
                ClickButton("clean_close_btn", coords, gen); break;
            case "close_draft":
                ExportPhase("两版均已完成：关闭草稿并返回首页");
                InterruptibleWait(waits["clean_close_btn"], gen);
                if (!IsOriginalDraftHome(draft, gen)) ClickButton("draft_close", coords, gen);
                break;
            case "return_home":
                ExportPhase("无字幕版 2/2 已提交：收起至首页");
                if (!IsOriginalDraftHome(draft, gen)) ClickButton("popup_close", coords, gen);
                break;
            case "verify_home":
                ExportPhase(mode == "dual_wait_close" ? "两版均已完成：核对已返回草稿首页" : "核对已返回草稿首页 · 无字幕版继续后台渲染");
                InterruptibleWait(waits[mode == "dual_wait_close" ? "draft_close" : "popup_close"], gen); WaitForReturnedHome(draft, gen, 30, .5); break;
            default: throw new InvalidOperationException("未知的双版导出步骤。");
        }
    }

    private bool CanResumeExport()
    {
        return _failedExport != null && _failedExport.Scope == _draftScope && _failedExport.Mode == _exportMode &&
            _failedExport.Template == _activeTemplatePath && _failedExport.Drafts.SequenceEqual(_drafts);
    }

    private bool IsOriginalDraftHome(Tuple<int, int, string> draft, int gen)
    {
        try { WaitForReturnedHome(draft, gen, 2, .1); return true; }
        catch (InvalidOperationException) { return false; }
    }

    private bool IsRecordedEditorVisible(Dictionary<string, int[]> coords, int gen)
    {
        CheckInterrupted(gen);
        Point point;
        return _coordinateFrames.ContainsKey("draft_close") && TryResolveButton("draft_close", coords, out point) &&
            _buttonImages.ContainsKey("draft_close") && LocateRecordedButton("draft_close", point).HasValue;
    }

    // A successful step is never replayed. The retry budget is shared by all steps of one draft.
    private static void RunExportSteps(ExportCursor cursor, int stepCount, int retries, Action<int> execute,
        Action<int, Exception> retry, Action check)
    {
        int used = 0;
        while (cursor.Step < stepCount)
        {
            check();
            try { execute(cursor.Step); cursor.Step++; }
            catch (ExportRetryableException error)
            {
                check();
                if (used >= retries) throw;
                retry(++used, error);
            }
        }
    }

    private Dictionary<string, string> _buttonImages = new Dictionary<string, string>();
    private Dictionary<string, string> _recordingImages;
    private Dictionary<string, int[]> _coordinateFrames = new Dictionary<string, int[]>();
    private int[] _lastButtonFrame;
    private IntPtr _lastButtonWindow;
    private Dictionary<string, int[]> _recordingFrames;
    // Capture dependencies also allow regression tests without moving the user's mouse.
    private Func<Point> _readCursor = ReadCursor;
    private Func<Point, int[]> _recordingWindow = RecordingWindow;
    private Func<Point, string> _captureButton = CaptureButtonImage;

    private static Point ReadCursor()
    {
        NativeWin32.POINT p;
        if (!NativeWin32.GetCursorPos(out p)) throw new InvalidOperationException("无法获取鼠标位置。");
        return new Point(p.X, p.Y);
    }

    private static int[] WindowFrame(IntPtr handle)
    {
        NativeWin32.RECT r;
        if (handle == IntPtr.Zero || NativeWin32.IsIconic(handle) || !NativeWin32.GetWindowRect(handle, out r))
            throw new InvalidOperationException("剪映窗口不可见，请返回剪映后重试。");
        return new[] { r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top, NativeWin32.WindowDpi(handle) };
    }

    private static int[] RecordingWindow(Point point)
    {
        IntPtr handle = NativeWin32.WindowFromPoint(new NativeWin32.POINT { X = point.X, Y = point.Y });
        if (!NativeWin32.IsJianyingWindow(handle)) throw new InvalidOperationException("鼠标必须放在剪映按钮上，不能放在进度卡或其他程序上。");
        return WindowFrame(NativeWin32.GetAncestor(handle, 2));
    }

    private static Point TranslatePoint(Point point, int[] before, int[] after)
    {
        if (before == null || after == null || before.Length != 5 || after.Length != 5 ||
            Math.Abs(before[2] - after[2]) > 2 || Math.Abs(before[3] - after[3]) > 2 || before[4] != after[4])
            throw new InvalidOperationException("剪映窗口大小或显示缩放已变化，请重新扫描草稿；导出按钮请按当前窗口重新录制。");
        return new Point(point.X + after[0] - before[0], point.Y + after[1] - before[1]);
    }

    private static bool TryTranslatePoint(Point point, int[] before, int[] after, out Point translated)
    {
        translated = point;
        if (before == null || after == null || before.Length != 5 || after.Length != 5 ||
            Math.Abs(before[2] - after[2]) > 2 || Math.Abs(before[3] - after[3]) > 2 || before[4] != after[4])
            return false;
        translated = new Point(point.X + after[0] - before[0], point.Y + after[1] - before[1]);
        return true;
    }

    private static bool TryTranslateButtonPoint(string step, Point point, int[] before, int[] after, Rectangle workingArea, out Point translated)
    {
        if (TryTranslatePoint(point, before, after, out translated)) return true;
        if ((!IsEditorExportStep(step) && step != "draft_close" && step != "hide_subtitles") || before == null || after == null || before.Length != 5 || after.Length != 5 || before[4] != after[4]) return false;
        var recorded = Rectangle.Intersect(new Rectangle(before[0], before[1], before[2], before[3]), workingArea);
        var current = Rectangle.Intersect(new Rectangle(after[0], after[1], after[2], after[3]), workingArea);
        if (recorded != current || recorded.Width < workingArea.Width * .8 || recorded.Height < workingArea.Height * .8) return false;
        // Maximized Qt windows alternate between invisible outer borders and borderless bounds.
        translated = point;
        return true;
    }

    private static bool ShouldMaximizeEditor(string step, int[] recorded, int[] current, Rectangle workingArea)
    {
        if (!IsEditorExportStep(step) || recorded == null || current == null || recorded.Length != 5 || current.Length != 5 ||
            recorded[4] != current[4] || current[2] < 1000 || current[3] < 600) return false;
        var expected = Rectangle.Intersect(new Rectangle(recorded[0], recorded[1], recorded[2], recorded[3]), workingArea);
        var shown = Rectangle.Intersect(new Rectangle(current[0], current[1], current[2], current[3]), workingArea);
        return expected.Width >= workingArea.Width * .8 && expected.Height >= workingArea.Height * .8 &&
            shown.Width < workingArea.Width * .8 && shown.Height < workingArea.Height * .8;
    }

    private static bool ShouldUseMainEditor(string step, int[] foreground, int[] candidate, bool foregroundIsHome)
    {
        return (IsEditorExportStep(step) || step == "draft_close") && foreground != null && candidate != null &&
            (foregroundIsHome || foreground[2] < 1000 || foreground[3] < 600) &&
            candidate[2] >= 1000 && candidate[3] >= 600;
    }

    private bool TryResolveButton(string step, Dictionary<string, int[]> coords, out Point point)
    {
        int[] p = coords[step];
        point = new Point(p[0], p[1]);
        int[] frame;
        if (!_coordinateFrames.TryGetValue(step, out frame)) return true;
        RequireJianyingForeground();
        IntPtr window = NativeWin32.GetAncestor(NativeWin32.GetForegroundWindow(), 2);
        _lastButtonFrame = WindowFrame(window);
        bool foregroundIsHome = _draftScope != null && window == _draftScope.Window;
        if ((IsEditorExportStep(step) || step == "draft_close") && (foregroundIsHome || _lastButtonFrame[2] < 1000 || _lastButtonFrame[3] < 600))
        {
            IntPtr editor = NativeWin32.FindJianyingWindow(_draftScope == null ? IntPtr.Zero : _draftScope.Window, window);
            if (editor != IntPtr.Zero && editor != window)
            {
                int[] editorFrame = WindowFrame(editor);
                if (ShouldUseMainEditor(step, _lastButtonFrame, editorFrame, foregroundIsHome))
                {
                    window = editor;
                    _lastButtonFrame = editorFrame;
                }
            }
        }
        _lastButtonWindow = window;
        Rectangle workingArea = System.Windows.Forms.Screen.FromHandle(window).WorkingArea;
        if (ShouldMaximizeEditor(step, frame, _lastButtonFrame, workingArea))
        {
            NativeWin32.ShowWindow(window, 3);
            return false;
        }
        return TryTranslateButtonPoint(step, point, frame, _lastButtonFrame, workingArea, out point);
    }

    private static void ValidateRecordedStep(string step, Point point, Dictionary<string, int[]> coords)
    {
        int[] previous;
        string closeStep = coords.ContainsKey("clean_close_btn") && coords["clean_close_btn"] != null ? "clean_close_btn" : "close_btn";
        if (step == "draft_close" && coords.TryGetValue(closeStep, out previous) && previous != null &&
            Math.Abs(point.X - previous[0]) <= 3 && Math.Abs(point.Y - previous[1]) <= 3)
            throw new InvalidOperationException("关闭草稿与关闭导出界面的坐标相同。请先点击关闭导出界面，再将鼠标移到关闭草稿/返回首页按钮录制。");
        if (step == "hide_subtitles" && coords.TryGetValue("close_btn", out previous) && previous != null &&
            Math.Abs(point.X - previous[0]) <= 3 && Math.Abs(point.Y - previous[1]) <= 3)
            throw new InvalidOperationException("请先关闭导出界面，再录制字幕轨道的隐藏图标，不能使用关闭按钮坐标。");
    }

    private void ValidateExportCoordinates(string mode)
    {
        if (mode == "wait_close" || mode == "dual_wait_close") ValidateRecordedStep("draft_close", new Point(_coords["draft_close"][0], _coords["draft_close"][1]), _coords);
        if (IsDualMode(mode) && (!_buttonImages.ContainsKey("hide_subtitles") ||
            RecordingSteps(mode).Any(key => !_coordinateFrames.ContainsKey(key))))
            throw new InvalidOperationException("请完整录制双版导出的 " + RecordingSteps(mode).Length + " 步，包括隐藏字幕后再次导出、确认导出及最后关闭按钮。");
        if (IsDualMode(mode)) LoadSubtitleEyeTemplate();
    }

    private static Bitmap CaptureArea(Rectangle area)
    {
        if (!System.Windows.Forms.SystemInformation.VirtualScreen.Contains(area)) throw new InvalidOperationException("识别位置超出屏幕，请重新录制或扫描。");
        var bitmap = new Bitmap(area.Width, area.Height, PixelFormat.Format24bppRgb);
        try { using (var g = Graphics.FromImage(bitmap)) g.CopyFromScreen(area.Location, Point.Empty, area.Size); return bitmap; }
        catch { bitmap.Dispose(); throw; }
    }

    private static string CaptureButtonImage(Point point)
    {
        // Include the button's text and outline, so dark backgrounds alone cannot match.
        var screen = System.Windows.Forms.SystemInformation.VirtualScreen;
        int halfWidth = Math.Min(40, Math.Min(point.X - screen.Left, screen.Right - point.X - 1));
        int halfHeight = Math.Min(12, Math.Min(point.Y - screen.Top, screen.Bottom - point.Y - 1));
        if (halfWidth < 4 || halfHeight < 4) throw new InvalidOperationException("请将鼠标放到按钮中间再按 F8。");
        using (var bitmap = CaptureArea(new Rectangle(point.X - halfWidth, point.Y - halfHeight, halfWidth * 2 + 1, halfHeight * 2 + 1)))
        using (var stream = new MemoryStream())
        {
            if (!MatchButton(bitmap, bitmap).HasValue) throw new InvalidOperationException("没有录到清晰按钮，请把鼠标移到按钮文字或图标中心再按 F8。");
            bitmap.Save(stream, ImageFormat.Png); return Convert.ToBase64String(stream.ToArray());
        }
    }

    private static double Grey(Color c) { return c.R * .299 + c.G * .587 + c.B * .114; }

    private static Point? MatchButton(Bitmap template, Bitmap search)
    {
        return MatchButtonCore(template, search, 2);
    }

    private static Point? MatchButtonCore(Bitmap template, Bitmap search, int stride)
    {
        // Normalized correlation tolerates hover highlights, but rejects flat patches.
        var samples = new List<Tuple<int, int, double>>(); double mean = 0;
        for (int y = 1; y < template.Height; y += stride) for (int x = 1; x < template.Width; x += stride)
        { double v = Grey(template.GetPixel(x, y)); samples.Add(Tuple.Create(x, y, v)); mean += v; }
        if (samples.Count == 0) return null;
        mean /= samples.Count;
        double variance = samples.Sum(s => (s.Item3 - mean) * (s.Item3 - mean));
        if (variance / samples.Count < 100) return null;
        double best = .90; Point? result = null; double nearest = double.MaxValue;
        for (int oy = 0; oy <= search.Height - template.Height; oy += stride)
        for (int ox = 0; ox <= search.Width - template.Width; ox += stride)
        {
            double sum = 0, sum2 = 0, cross = 0;
            foreach (var s in samples) { double v = Grey(search.GetPixel(ox + s.Item1, oy + s.Item2)); sum += v; sum2 += v * v; cross += (s.Item3 - mean) * v; }
            double other = sum2 - sum * sum / samples.Count;
            if (other / samples.Count < 100 || Math.Abs(sum / samples.Count - mean) > 55) continue;
            double score = cross / Math.Sqrt(variance * other);
            double distance = Math.Abs(ox - (search.Width - template.Width) / 2) + Math.Abs(oy - (search.Height - template.Height) / 2);
            if (score > best + .002 || score >= best && distance < nearest)
            { best = score; nearest = distance; result = new Point(ox + template.Width / 2, oy + template.Height / 2); }
        }
        return result;
    }

    private Point? LocateRecordedButton(string step, Point expected)
    {
        string encoded;
        if (!_buttonImages.TryGetValue(step, out encoded)) return null;
        using (var stream = new MemoryStream(Convert.FromBase64String(encoded)))
        using (var template = new Bitmap(stream))
        {
            if (template.Width > 200 || template.Height > 100) throw new InvalidOperationException("按钮图像模板无效，请重新录制。");
            var box = new Rectangle(expected.X - template.Width / 2 - 12, expected.Y - template.Height / 2 - 12, template.Width + 24, template.Height + 24);
            box.Intersect(System.Windows.Forms.SystemInformation.VirtualScreen);
            using (var search = CaptureArea(box))
            {
                var found = step == "draft_close" ? MatchDraftCloseButton(template, search) : MatchButton(template, search);
                return found.HasValue ? (Point?)new Point(box.X + found.Value.X, box.Y + found.Value.Y) : null;
            }
        }
    }

    private static Bitmap CloseIconMask(Bitmap source)
    {
        var mask = new Bitmap(source.Width, source.Height);
        for (int y = 0; y < source.Height; y++) for (int x = 0; x < source.Width; x++) {
            Color color = source.GetPixel(x, y);
            int min = Math.Min(color.R, Math.Min(color.G, color.B)), max = Math.Max(color.R, Math.Max(color.G, color.B));
            // Match the light X, without the red hover fill or dark window background.
            mask.SetPixel(x, y, min >= 120 && max - min <= 45 ? Color.White : Color.Black);
        }
        return mask;
    }

    private static Point? MatchDraftCloseButton(Bitmap template, Bitmap search)
    {
        var normal = MatchButton(template, search);
        if (normal.HasValue) return normal;
        using (var icon = CloseIconMask(template))
        using (var scene = CloseIconMask(search))
        {
            var exact = MatchButtonCore(icon, scene, 1);
            return exact ?? MatchCloseIconShape(icon, scene);
        }
    }

    private static List<Point> CloseIconPixels(Bitmap mask, int cx, int cy, int radius)
    {
        var pixels = new List<Point>();
        for (int y = -radius; y <= radius; y++)
        for (int x = -radius; x <= radius; x++)
            if (mask.GetPixel(cx + x, cy + y).R != 0) pixels.Add(new Point(x, y));
        return pixels;
    }

    private static Point? MatchCloseIconShape(Bitmap icon, Bitmap scene)
    {
        int radius = Math.Min(8, (Math.Min(icon.Width, icon.Height) - 1) / 2);
        var recorded = CloseIconPixels(icon, icon.Width / 2, icon.Height / 2, radius);
        // The light strokes of an X reach all four quadrants. A dash or a box
        // must not pass the relaxed match when stroke widths differ.
        if (recorded.Count < 12 || !HasCloseIconDiagonals(recorded)) return null;
        var expected = new Point(scene.Width / 2, scene.Height / 2);
        Point? match = null;
        int nearest = int.MaxValue;
        for (int y = Math.Max(radius, expected.Y - 8); y <= Math.Min(scene.Height - radius - 1, expected.Y + 8); y++)
        for (int x = Math.Max(radius, expected.X - 8); x <= Math.Min(scene.Width - radius - 1, expected.X + 8); x++)
        {
            int distance = Math.Abs(x - expected.X) + Math.Abs(y - expected.Y);
            if (distance >= nearest) continue;
            var candidate = CloseIconPixels(scene, x, y, radius);
            if (candidate.Count < 12 || !HasCloseIconDiagonals(candidate)) continue;
            int overlap = recorded.Intersect(candidate).Count();
            if (overlap * 2 < Math.Max(recorded.Count, candidate.Count)) continue;
            if (CloseIconCoverage(recorded, candidate) < .88 || CloseIconCoverage(candidate, recorded) < .88) continue;
            match = new Point(x, y);
            nearest = distance;
        }
        return match;
    }

    private static bool HasCloseIconDiagonals(List<Point> pixels)
    {
        return pixels.Count(pixel => Math.Abs(Math.Abs(pixel.X) - Math.Abs(pixel.Y)) <= 2) >= pixels.Count * .85 &&
            pixels.Any(p => p.X <= -3 && p.Y <= -3) && pixels.Any(p => p.X >= 3 && p.Y <= -3) &&
            pixels.Any(p => p.X <= -3 && p.Y >= 3) && pixels.Any(p => p.X >= 3 && p.Y >= 3);
    }

    private static double CloseIconCoverage(List<Point> source, List<Point> target)
    {
        return (double)source.Count(a => target.Any(b => Math.Abs(a.X - b.X) <= 1 && Math.Abs(a.Y - b.Y) <= 1)) / source.Count;
    }

    private static bool LegacyButtonReady(string mode, Bitmap patch)
    {
        int cyan = 0, bright = 0, dark = 0, total = 0;
        for (int y = 0; y < patch.Height; y += 2) for (int x = 0; x < patch.Width; x += 2)
        {
            Color c = patch.GetPixel(x, y); int value = Math.Max(c.R, Math.Max(c.G, c.B)); total++;
            if (c.R < 80 && c.G > 130 && c.B > 130) cyan++;
            if (value > 160) bright++; if (value < 100) dark++;
        }
        return mode == "return_home" ? cyan >= Math.Max(4, total / 10) : cyan == 0 && bright >= 4 && dark >= total / 4;
    }

    private void ClickButton(string step, Dictionary<string, int[]> coords, int gen, Action validateTarget = null)
    {
        Point point = Point.Empty;
        Point? found = null;
        Point? previous = null;
        int stable = 0;
        bool matchedWindow = false;
        Point? avoided = null;
        for (int n = 0; n < 60; n++)
        {
            CheckInterrupted(gen);
            if (TryResolveButton(step, coords, out point))
            {
                matchedWindow = true;
                if (!avoided.HasValue || avoided.Value != point) { AvoidExportTarget(point, gen); avoided = point; }
                if (_buttonImages.ContainsKey(step)) found = LocateRecordedButton(step, point);
                else if (NativeWin32.IsJianyingWindow(NativeWin32.WindowFromPoint(new NativeWin32.POINT { X = point.X, Y = point.Y })) &&
                    (!IsEditorExportStep(step) || ExportButtonVisible(point))) found = point;
                else found = null;
                stable = found.HasValue && previous.HasValue && Math.Abs(found.Value.X - previous.Value.X) <= 2 && Math.Abs(found.Value.Y - previous.Value.Y) <= 2 ? stable + 1 : found.HasValue ? 1 : 0;
                previous = found;
                if (stable >= 2) break;
            }
            else { found = null; previous = null; stable = 0; }
            InterruptibleWait(.5, gen);
        }
        if (stable < 2) throw new ExportRetryableException(matchedWindow
            ? "未找到录制的按钮（" + step + "），已停止以免误点，请确认界面或重新录制。"
            : "等待剪映切换到录制窗口超时（" + step + "）。当前窗口：" + (_lastButtonFrame == null ? "未知" : string.Join(",", _lastButtonFrame)) + "；请确认草稿已打开且窗口大小和显示缩放未改变。");
        Point target = found.Value;
        IntPtr matchedButtonWindow = _lastButtonWindow;
        AvoidExportTarget(target, gen);
        SafeClick(target.X, target.Y, gen, () => {
            Point current;
            if (!TryResolveButton(step, coords, out current) || Math.Abs(current.X - point.X) > 2 || Math.Abs(current.Y - point.Y) > 2)
                throw new ExportRetryableException("剪映窗口在点击前发生切换，请等待界面稳定。");
            if (step == "draft_close" && _coordinateFrames.ContainsKey(step) &&
                (_lastButtonWindow != matchedButtonWindow ||
                 NativeWin32.GetAncestor(NativeWin32.WindowFromPoint(new NativeWin32.POINT { X = target.X, Y = target.Y }), 2) != matchedButtonWindow))
                throw new ExportRetryableException("关闭草稿按钮被其他窗口挡住，等待剪映编辑窗口就绪后重试。");
            if (validateTarget != null) validateTarget();
        });
    }

    private static bool ExportButtonVisible(Point point)
    {
        using (var patch = CaptureArea(new Rectangle(point.X - 20, point.Y - 8, 41, 17)))
            return LegacyButtonReady("return_home", patch);
    }

    private void AvoidExportTarget(Point point, int gen)
    {
        lock (_lock)
        {
            if (_exportProgress == null) return;
            _exportProgress["avoid"] = new[] { new[] { point.X, point.Y } };
            EmitProgress(_exportProgress, "export-progress", "running", Convert.ToString(_exportProgress["message"]));
        }
        InterruptibleWait(.16, gen);
    }

    private void ExportPhase(string message)
    {
        lock (_lock) { Log(message); EmitProgress(_exportProgress, "export-progress", "running", message + " · F10 结束运行"); }
    }

    private void LoadAutomationTemplate(IDictionary data)
    {
        // Always reset optional fields: a legacy template must not inherit another one's images.
        _buttonImages = new Dictionary<string, string>(); _coordinateFrames = new Dictionary<string, int[]>();
        var images = data["button_images"] as IDictionary; var frames = data["coordinate_frames"] as IDictionary;
        foreach (string step in _coords.Keys)
        {
            if (images != null && images.Contains(step) && images[step] is string && ((string)images[step]).Length < 100000) _buttonImages[step] = (string)images[step];
            var values = frames == null ? null : frames[step] as IList;
            if (values != null && values.Count == 5) _coordinateFrames[step] = values.Cast<object>().Select(Convert.ToInt32).ToArray();
        }
        string closedEye = images == null ? null : images[SubtitleEyeClosed] as string;
        if (_buttonImages.ContainsKey(SubtitleEyeOpen) && closedEye != null && closedEye.Length < 100000)
            _buttonImages[SubtitleEyeClosed] = closedEye;
        if (HasLegacyDualCoordinates(data["coords"] as IDictionary)) {
            foreach (string key in new[] { "export", "confirm" }) {
                if (!_coordinateFrames.ContainsKey(key + "_clean") && _coordinateFrames.ContainsKey(key)) _coordinateFrames[key + "_clean"] = (int[])_coordinateFrames[key].Clone();
                if (!_buttonImages.ContainsKey(key + "_clean") && _buttonImages.ContainsKey(key)) _buttonImages[key + "_clean"] = _buttonImages[key];
            }
        }
    }
}
