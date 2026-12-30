using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading;
using System.Web.Script.Serialization;

internal static class JianYingNativeTests
{
    private static JianYingEngine engine;
    private static int checks;
    private static object Call(string name, params object[] args) {
        try { return typeof(JianYingEngine).GetMethod(name, BindingFlags.Instance | BindingFlags.Static | BindingFlags.NonPublic).Invoke(engine, args); }
        catch (TargetInvocationException ex) { throw ex.InnerException; }
    }
    private static object Field(string name) { return typeof(JianYingEngine).GetField(name, BindingFlags.Instance | BindingFlags.NonPublic).GetValue(engine); }
    private static void Set(string name, object value) { typeof(JianYingEngine).GetField(name, BindingFlags.Instance | BindingFlags.NonPublic).SetValue(engine, value); }
    private static void Check(bool value, string name) { if (!value) throw new Exception(name); checks++; }
    private static void Reject(Action action, string name) { bool failed = false; try { action(); } catch (InvalidOperationException) { failed = true; } Check(failed, name); }
    private static Dictionary<string, object> Args(params object[] pairs) { var result = new Dictionary<string, object>(); for (int i = 0; i < pairs.Length; i += 2) result[(string)pairs[i]] = pairs[i + 1]; return result; }
    private static void Wait(Func<bool> ready) { var until = DateTime.UtcNow.AddSeconds(5); while (!ready()) { if (DateTime.UtcNow > until) throw new Exception("Timed out"); Thread.Sleep(10); } }
    private static void ModeWaitAndRenameChecks(string root) {
        string config = Path.Combine(root, "settings.json");
        engine.Close();
        File.WriteAllText(config, "{\"export_mode\":\"return_home\",\"step_waits\":{\"open_draft\":12.3,\"export\":4.4}}");
        engine = new JianYingEngine(root);
        Check(((Dictionary<string,double>)engine.Snapshot()["waits"])["open_draft"] == 12.3, "legacy waits imported into return-home");
        engine.Dispatch("settings", Args("mode", "wait_close"));
        Check(((Dictionary<string,double>)engine.Snapshot()["waits"])["open_draft"] == 12.3, "legacy waits also imported into wait-close");
        engine.Dispatch("settings", Args("waits", Args("open_draft", 25.6)));
        engine.Dispatch("settings", Args("mode", "return_home"));
        Check((int)engine.Snapshot()["retryCount"] == 2, "existing installations default to two retries");
        engine.Dispatch("settings", Args("retryCount", 5));
        Reject(() => engine.Dispatch("settings", Args("retryCount", 6, "mode", "wait_close")), "retry bounds validated before mode mutation");
        Reject(() => engine.Dispatch("settings", Args("retryCount", 1.5)), "fractional retry limit rejected");
        Check((string)engine.Snapshot()["mode"] == "return_home", "invalid retry settings do not switch mode");
        engine.Close(); engine = new JianYingEngine(root);
        Check((int)engine.Snapshot()["retryCount"] == 5, "retry count survives restart");
        engine.Dispatch("settings", Args("retryCount", 0));
        Check((int)engine.Snapshot()["retryCount"] == 0, "automatic retries can be disabled");
        Check(((Dictionary<string,double>)engine.Snapshot()["waits"])["open_draft"] == 12.3, "wait-close changes do not affect return-home");
        Reject(() => engine.Dispatch("settings", Args("mode", "wait_close", "waits", Args("open_draft", 3, "export", 700))), "invalid settings rejected atomically");
        Check((string)engine.Snapshot()["mode"] == "return_home", "invalid settings leave mode unchanged");
        engine.Dispatch("settings", Args("waitsMode", "wait_close", "waits", Args("confirm", 6.7)));
        Check((string)engine.Snapshot()["mode"] == "return_home", "editing a named profile does not switch active mode");
        engine.Close(); engine = new JianYingEngine(root);
        engine.Dispatch("settings", Args("mode", "wait_close"));
        var waits = (Dictionary<string,double>)engine.Snapshot()["waits"];
        Check(waits["open_draft"] == 25.6 && waits["confirm"] == 6.7 && waits["export"] == 4.4, "mode-specific waits survive restart, invalid request caused no partial writes");
        engine.Dispatch("settings", Args("mode", "return_home"));
        string dir = Path.Combine(root,"rename-cases"); Directory.CreateDirectory(dir);
        string a = Path.Combine(dir,"alpha.mp4"), b = Path.Combine(dir,"beta.mp4"); File.WriteAllText(a,"a"); File.WriteAllText(b,"b");
        File.WriteAllText(Path.Combine(dir,"统一.mp4"), "existing");
        engine.Dispatch("files", Args("files", new[] {a,b}));
        Call("FillAiRename", new object[] { new ArrayList {Args("old","alpha","new","统一"),Args("old","beta.mp4","new","统一")} });
        var plan = (List<Dictionary<string,object>>)Field("_plan");
        Check((string)plan[0]["new_name"] == "统一_2.mp4" && (string)plan[1]["new_name"] == "统一_3.mp4", "omitted extensions inherited and occupied/duplicate targets suffixed");
        Check(File.ReadAllText(a) == "a" && File.ReadAllText(Path.Combine(dir,"统一.mp4")) == "existing", "preview never renames or overwrites files");
        Reject(() => Call("FillAiRename", new object[] { new ArrayList { Args("old","alpha.mp4","new","changed.exe") } }), "explicit extension changes rejected");
        Reject(() => Call("FillAiRename", new object[] { new ArrayList { Args("old","../alpha.mp4","new","escape") } }), "AI path traversal rejected");
        string subtitle = Path.Combine(dir,"alpha.srt"); File.WriteAllText(subtitle,"subtitle");
        engine.Dispatch("files", Args("files", new[] {a,subtitle}));
        Reject(() => Call("FillAiRename", new object[] { new ArrayList {Args("old","alpha","new","title")} }), "ambiguous video/subtitle stems rejected");
        engine.Dispatch("files", Args("files", new[] {a,b}));
        Call("RegexPreview", "", "标题第7集");
        plan = (List<Dictionary<string,object>>)Field("_plan");
        Check(plan.Count == 2 && (string)plan[0]["new_name"] == "标题第7集.mp4" && (string)plan[1]["new_name"] == "标题第8集.mp4", "individually selected unnumbered files use template start number");
        engine.Dispatch("files", Args("files", new string[0]));
        Check(((List<Dictionary<string,object>>)Field("_plan")).Count == 0, "clear selection clears preview without deleting files");
    }
    private static void ExportRetryChecks()
    {
        var type = typeof(JianYingEngine).GetNestedType("ExportCursor", BindingFlags.NonPublic);
        var errorType = typeof(JianYingEngine).GetNestedType("ExportRetryableException", BindingFlags.NonPublic);
        Func<Exception> transient = () => (Exception)Activator.CreateInstance(errorType, new object[] { "fixture button unavailable" });
        var cursor = Activator.CreateInstance(type);
        int[] calls = new int[7]; int retries = 0;
        Action<int> execute = step => { calls[step]++; if (step == 6 && calls[step] < 3) throw transient(); };
        Action<int,Exception> report = (attempt, error) => { retries++; Check(attempt == retries, "retry count is one-based and monotonic"); };
        Call("RunExportSteps", cursor, 7, 2, execute, report, new Action(() => {}));
        Check(calls.Take(6).All(n => n == 1) && calls[6] == 3, "fourth-step retries do not repeat export submission");
        Check((int)type.GetField("Step").GetValue(cursor) == 7 && retries == 2, "two retries complete the failed step");
        cursor = Activator.CreateInstance(type); int attempts = 0;
        Reject(() => Call("RunExportSteps", cursor, 7, 0, new Action<int>(step => { attempts++; throw transient(); }), report, new Action(() => {})), "zero retry limit fails immediately");
        Check(attempts == 1 && (int)type.GetField("Step").GetValue(cursor) == 0, "initial attempt is not counted as a retry");
        cursor = Activator.CreateInstance(type); retries = 0;
        Reject(() => Call("RunExportSteps", cursor, 7, 2, new Action<int>(step => { throw transient(); }), report, new Action(() => {})), "retry exhaustion keeps the failed checkpoint");
        Check(retries == 2, "retry exhaustion uses exactly the configured budget");
        cursor = Activator.CreateInstance(type); retries = 0; var seen = new HashSet<int>();
        Reject(() => Call("RunExportSteps", cursor, 7, 1, new Action<int>(step => { if (seen.Add(step)) throw transient(); }), report, new Action(() => {})), "retry budget shared across the whole episode");
        Check(retries == 1 && (int)type.GetField("Step").GetValue(cursor) == 1, "later step failure does not reset budget");
        Call("RunExportSteps", cursor, 7, 0, new Action<int>(step => { Check(step >= 1, "manual retry skips successful earlier steps"); }), report, new Action(() => {}));
        cursor = Activator.CreateInstance(type); retries = 0; bool cancelled = false;
        try { Call("RunExportSteps", cursor, 7, 5, new Action<int>(step => { throw new OperationCanceledException(); }), report, new Action(() => {})); }
        catch (OperationCanceledException) { cancelled = true; }
        Check(cancelled && retries == 0, "F10 cancellation never retries");
        bool stop = false; cursor = Activator.CreateInstance(type); attempts = 0; cancelled = false;
        try { Call("RunExportSteps", cursor, 7, 5, new Action<int>(step => { attempts++; throw transient(); }),
            new Action<int,Exception>((attempt,error) => stop = true), new Action(() => { if (stop) throw new OperationCanceledException(); })); }
        catch (OperationCanceledException) { cancelled = true; }
        Check(cancelled && attempts == 1, "F10 during retry delay prevents the next attempt");
        cursor = Activator.CreateInstance(type); retries = 0;
        Reject(() => Call("RunExportSteps", cursor, 7, 5, new Action<int>(step => { throw new InvalidOperationException("invalid configuration"); }), report, new Action(() => {})), "invalid configuration is not retried");
        Check(retries == 0, "permanent errors stop immediately");
    }

    private static void CoordinateModeChecks(string root)
    {
        string homePath = Path.Combine(root, "mode-home.json"), closePath = Path.Combine(root, "mode-close.json");
        var json = new JavaScriptSerializer();
        var res = (int[])Call("GetScreenResolution");
        File.WriteAllText(homePath, json.Serialize(Args("template_name", "home", "screen_resolution", res, "coords",
            Args("export", new[] {20,20}, "confirm", new[] {30,30}, "popup_close", new[] {40,40}))));
        File.WriteAllText(closePath, json.Serialize(Args("template_name", "close", "screen_resolution", res, "coords",
            Args("export", new[] {20,20}, "confirm", new[] {30,30}, "close_btn", new[] {40,40}, "draft_close", new[] {50,50}))));
        engine.Dispatch("select_template", Args("id", "mode-close.json"));
        Check((string)engine.Snapshot()["mode"] == "wait_close" && (bool)engine.Snapshot()["coordinatesReady"], "legacy four-step selection sets matching mode");
        engine.Dispatch("select_template", Args("id", "mode-home.json"));
        Check((string)engine.Snapshot()["mode"] == "return_home", "legacy three-step selection sets matching mode");
        engine.Dispatch("settings", Args("mode", "wait_close"));
        Check((string)engine.Snapshot()["templateId"] == "mode-close.json", "mode switch restores its remembered template");
        engine.Close(); engine = new JianYingEngine(root);
        Check((string)engine.Snapshot()["mode"] == "wait_close" && (string)engine.Snapshot()["templateId"] == "mode-close.json", "template and mode survive restart");
        engine.Dispatch("settings", Args("mode", "return_home"));
        Check((string)engine.Snapshot()["templateId"] == "mode-home.json", "other mode template survives restart");
        Reject(() => engine.Dispatch("select_template", Args("id", "../mode-home.json")), "template path traversal rejected");
        Reject(() => engine.Dispatch("select_template", Args("id", "missing.json")), "missing template rejected");
        Check((string)engine.Snapshot()["templateId"] == "mode-home.json", "failed template selection preserves existing choice");
        engine.Dispatch("settings", Args("retryCount", 2));
    }
    private static string Scope(string heading) { return "{\"heading\":{\"text\":\"" + heading + "\",\"box\":{\"top\":200,\"left\":150,\"bottom\":230,\"right\":300}},\"region\":{\"top\":240,\"left\":150,\"bottom\":800,\"right\":800}}"; }
    private static void DualExportChecks(string root)
    {
        var saved = new Dictionary<string,string>();
        foreach (string mode in new[] {"dual_subtitle", "dual_wait_close"}) {
            engine.Dispatch("settings", Args("mode", mode));
            Check((string)engine.Snapshot()["templateId"] == "" && !(bool)engine.Snapshot()["coordinatesReady"], "dual mode requires its own template");
            double delay = mode == "dual_subtitle" ? 2.8 : 4.1;
            engine.Dispatch("settings", Args("waits", Args("hide_subtitles", delay, "export_clean", delay + 1, "confirm_clean", delay + 2)));
            UseFakeRecording(); engine.Dispatch("wizard", Args());
            string[] expected = mode == "dual_subtitle"
                ? new[] {"export", "confirm", "close_btn", "hide_subtitles", "export_clean", "confirm_clean", "popup_close"}
                : new[] {"export", "confirm", "close_btn", "hide_subtitles", "export_clean", "confirm_clean", "clean_close_btn", "draft_close"};
            for (int n = 0; n < expected.Length; n++) {
                var progress = (IDictionary)engine.Snapshot()["recordingProgress"];
                Check((string)progress["step"] == expected[n] && (int)progress["current"] == n + 1 &&
                    (int)progress["completed"] == n && (int)progress["total"] == expected.Length, mode + " F8 order and counts");
                if (expected[n] == "export_clean") {
                    Set("_captureSubtitleArea", new Func<Rectangle, Bitmap>(area => SubtitleEyeFixture(area.Size, false)));
                    Record(false, false);
                    Check(Field("_recState").Equals("export_clean") && Convert.ToString(engine.Snapshot()["recordingError"]).Contains("闭眼"), "same-state recording cannot advance");
                    Set("_captureSubtitleArea", new Func<Rectangle, Bitmap>(area => SubtitleEyeFixture(area.Size, true)));
                }
                Record(false, false);
            }
            saved[mode] = (string)engine.Snapshot()["templateId"];
            Check(!(bool)engine.Snapshot()["recording"] && (bool)engine.Snapshot()["coordinatesReady"], mode + " recording completes");
            Call("ValidateExportCoordinates", mode);
            var coords = (Dictionary<string,int[]>)Field("_coords");
            Check(!coords.ContainsKey("export_name") && !coords["export_clean"].SequenceEqual(coords["export"]) &&
                !coords["confirm_clean"].SequenceEqual(coords["confirm"]), "no name input and separate second export coordinates");
            Check(((Dictionary<string,string>)Field("_buttonImages")).ContainsKey("hide_subtitles"), "visible subtitle glyph captured");
            Check(((Dictionary<string,string>)Field("_buttonImages")).ContainsKey("subtitle_eye_closed"), "closed subtitle glyph captured without extra hotkey");
            SubtitleRegionChecks();
            if (mode == "dual_wait_close") {
                Check(((Dictionary<string,string>)Field("_buttonImages")).ContainsKey("clean_close_btn"), "second completion button captured for render wait");
                Reject(() => Call("ValidateRecordedStep", "draft_close", new Point(coords["clean_close_btn"][0],coords["clean_close_btn"][1]), coords),
                    "draft close cannot reuse second export close");
            }
        }
        Check(saved["dual_subtitle"] != saved["dual_wait_close"], "dual modes have independent templates");
        engine.Dispatch("settings", Args("mode", "return_home"));
        Check((string)engine.Snapshot()["templateId"] == "mode-home.json", "dual coordinates do not leak into home mode");
        engine.Dispatch("settings", Args("mode", "wait_close"));
        Check(((Dictionary<string,double>)engine.Snapshot()["waits"])["export"] == 4.4, "dual waits do not change wait-close");
        foreach (string mode in saved.Keys) {
            engine.Dispatch("settings", Args("mode", mode));
            engine.Close(); engine = new JianYingEngine(root);
            var state = engine.Snapshot();
            Check((string)state["mode"] == mode && (string)state["templateId"] == saved[mode], mode + " selection survives restart");
            double delay = mode == "dual_subtitle" ? 2.8 : 4.1;
            var waits = (Dictionary<string,double>)state["waits"];
            Check(waits["hide_subtitles"] == delay && waits["export_clean"] == delay + 1 && waits["confirm_clean"] == delay + 2, "independent second export delays survive restart");
            var incomplete = Args("export_mode", mode, "coords", Args("export", new[]{1,1}, "confirm", new[]{2,2}, "popup_close", new[]{3,3}));
            Check((string)Call("CoordinateTemplateMode", incomplete) == "", "incomplete dual template cannot masquerade as home mode");
        }
        var json = new JavaScriptSerializer();
        var old = json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(root, saved["dual_subtitle"])));
        var oldCoords = (IDictionary)old["coords"];
        oldCoords.Remove("export_clean"); oldCoords.Remove("confirm_clean"); oldCoords["export_name"] = new[] {99,101};
        var oldFrames = (IDictionary)old["coordinate_frames"];
        oldFrames.Remove("export_clean"); oldFrames.Remove("confirm_clean");
        File.WriteAllText(Path.Combine(root, "legacy-dual.json"), json.Serialize(old));
        engine.Dispatch("select_template", Args("id", "legacy-dual.json"));
        var migrated = (Dictionary<string,int[]>)Field("_coords");
        Check((string)engine.Snapshot()["mode"] == "dual_subtitle" && !migrated.ContainsKey("export_name") &&
            migrated["export_clean"].SequenceEqual(migrated["export"]) && migrated["confirm_clean"].SequenceEqual(migrated["confirm"]),
            "legacy six-point recording migrates without name input");
        Call("ValidateExportCoordinates", "dual_subtitle");
        ((IDictionary)old["button_images"]).Remove("subtitle_eye_closed");
        File.WriteAllText(Path.Combine(root, "visible-eye-only.json"), json.Serialize(old));
        engine.Dispatch("select_template", Args("id", "visible-eye-only.json"));
        Reject(() => Call("ValidateExportCoordinates", "dual_subtitle"), "legacy single-eye template cannot infer closed state");

        var type = typeof(JianYingEngine).GetNestedType("ExportCursor", BindingFlags.NonPublic);
        var transientType = typeof(JianYingEngine).GetNestedType("ExportRetryableException", BindingFlags.NonPublic);
        Func<Exception> transient = () => (Exception)Activator.CreateInstance(transientType, new object[]{"fixture"});
        foreach (string mode in saved.Keys) {
            engine.Dispatch("select_template", Args("id", saved[mode]));
            var cursor = Activator.CreateInstance(type);
            var steps = (string[])Call("DualStepsForMode", mode);
            Check(!steps.Any(s => s.Contains("name")), "runtime contains no name input operation");
            var calls = new List<string>(); int hiddenTries = 0;
            Reject(() => Call("RunExportSteps", cursor, steps.Length, 1, new Action<int>(index => {
                string step = steps[index]; calls.Add(step);
                if (step == "check_hidden" && hiddenTries++ == 0 || step == "verify_home") throw transient();
            }), new Action<int,Exception>((attempt,error) => {}), new Action(() => {})), "dual retry exhaustion keeps last verification checkpoint");
            Check(calls.Count(s => s == "hide_subtitles") == 1 && calls.Count(s => s == "confirm_first") == 1 &&
                calls.Count(s => s == "confirm_clean") == 1, "retry does not toggle subtitles or resubmit either export");
            Check(calls.IndexOf("wait_first") < calls.IndexOf("hide_subtitles") && calls.IndexOf("check_hidden") < calls.IndexOf("confirm_clean"), "first render completes before hiding and second export");
            if (mode == "dual_wait_close")
                Check(steps.Skip(9).SequenceEqual(new[]{"confirm_clean","wait_clean","close_clean","close_draft","verify_home"}), "second render completes before result close, draft close and home verification");
            Call("RunExportSteps", cursor, steps.Length, 0, new Action<int>(index => Check(steps[index] == "verify_home", "manual resume only verifies home")),
                new Action<int,Exception>((attempt,error) => {}), new Action(() => {}));
            var drafts = new List<Tuple<int,int,string>> { Tuple.Create(100,100,"fixture") };
            Call("BeginExportProgress", 0, mode, drafts, (Dictionary<string,int[]>)Field("_coords"));
            Call("ExportStep", 1, "fixture", true); Call("FinishExportProgress", mode, null);
            string message = Convert.ToString(((IDictionary)engine.Snapshot()["exportProgress"])["message"]);
            Check(mode == "dual_subtitle" ? message.Contains("无字幕版正在后台导出") :
                message.Contains("均已完成") && message.Contains("已关闭草稿") && !message.Contains("正在后台导出"),
                "completion language distinguishes submitted from fully rendered");
        }
        engine.Dispatch("settings", Args("mode", "return_home"));
    }
    private static string Card(int index) { int row = index / 5, col = index % 5; return "{\"kind\":\"draft\",\"name\":\"草稿" + index + "\",\"bounds\":{\"left\":" + (col * 190) + ",\"right\":" + (col * 190 + 150) + ",\"top\":" + (row * 300) + ",\"bottom\":" + (row * 300 + 200) + "}}"; }
    private static void Record(bool wrongToken, bool fail) {
        Call("OnKeyF8");
        Wait(() => Field("_recordingCapture") != null);
        var slot = Field("_recordingCapture"); var type = slot.GetType();
        string id = (string)type.GetField("Id").GetValue(slot), token = (string)type.GetField("Token").GetValue(slot);
        if (wrongToken) {
            engine.Dispatch("recording_capture_ready", Args("id", id, "token", "old", "error", ""));
            Check(!((ManualResetEventSlim)type.GetField("Ready").GetValue(slot)).IsSet, "stale capture token ignored");
            Check((bool)engine.Snapshot()["recording"], "snapshot responds while waiting for capture");
        }
        engine.Dispatch("recording_capture_ready", Args("id", id, "token", token, "error", fail ? "hide failed" : ""));
        Wait(() => Field("_recordingCapture") == null);
    }
    private static void UseFakeRecording()
    {
        Set("_readCursor", new Func<Point>(() => {
            string step = Convert.ToString(Field("_recState"));
            return step == "draft_close" ? new Point(60, 80) : step == "close_btn" ? new Point(500, 350) :
                step == "hide_subtitles" ? new Point(70,500) : step == "export_clean" ? new Point(730,120) :
                step == "confirm_clean" ? new Point(730,240) : step == "clean_close_btn" ? new Point(510,350) : new Point(700, 120);
        }));
        Set("_recordingWindow", new Func<Point, int[]>(p => new[] { 0, 0, 1920, 1080, 96 }));
        Set("_captureSubtitleArea", new Func<Rectangle, Bitmap>(area => SubtitleEyeFixture(area.Size, false)));
        Set("_captureButton", new Func<Point, string>(p => {
            using (var image = new Bitmap(81, 25)) using (var g = Graphics.FromImage(image)) using (var stream = new MemoryStream()) {
                g.Clear(Color.FromArgb(30, 30, 30)); g.DrawLine(Pens.White, 25, 5, 55, 20); image.Save(stream, ImageFormat.Png); return Convert.ToBase64String(stream.ToArray());
            }
        }));
    }
    private static Bitmap SubtitleEyeFixture(Size size, bool closed)
    {
        var image = new Bitmap(size.Width, size.Height);
        int eye = size.Width - size.Height / 2 - 1;
        using (var g = Graphics.FromImage(image)) {
            g.Clear(Color.FromArgb(38, 38, 38));
            g.DrawLine(Pens.LightGray, 10, 4, 25, 4);
            g.DrawLine(Pens.LightGray, 13, 4, 13, 12);
            g.DrawLine(Pens.LightGray, 22, 4, 22, 12);
            g.DrawRectangle(Pens.LightGray, eye - 27, 6, 6, 5);
            g.DrawEllipse(Pens.White, eye - 5, 5, 10, 6);
            g.FillRectangle(Brushes.White, eye, 7, 2, 2);
            if (closed) {
                using (var background = new SolidBrush(Color.FromArgb(38, 38, 38))) g.FillRectangle(background, eye - 6, 3, 13, 11);
                g.DrawArc(Pens.LightGray, eye - 5, 2, 10, 9, 15, 150);
                g.DrawLine(Pens.LightGray, eye - 5, 12, eye + 5, 3);
            }
        }
        return image;
    }

    private static void SubtitleRegionChecks()
    {
        var template = Call("LoadSubtitleEyeTemplate");
        using (var open = SubtitleEyeFixture(new Size(73, 17), false))
        using (var closed = SubtitleEyeFixture(new Size(73, 17), true))
        using (var scene = new Bitmap(90, 530))
        using (var g = Graphics.FromImage(scene)) {
            Action clear = () => g.Clear(Color.FromArgb(38, 38, 38));
            clear();
            g.DrawImageUnscaled(open, 5, 330);
            g.DrawEllipse(Pens.White, 64, 142, 10, 6);
            var match = Call("FindSubtitleEye", scene, template);
            Check(match != null && (Point)match.GetType().GetField("Point").GetValue(match) == new Point(69, 338) &&
                !(bool)match.GetType().GetField("Closed").GetValue(match), "relocated subtitle row identified, unrelated eye ignored");
            clear();
            g.DrawImageUnscaled(closed, 7, 251);
            match = Call("FindSubtitleEye", scene, template);
            Check(match != null && (Point)match.GetType().GetField("Point").GetValue(match) == new Point(71, 259) &&
                (bool)match.GetType().GetField("Closed").GetValue(match), "closed eye requires positive match");
            g.DrawImageUnscaled(open, 7, 350);
            Check(Call("FindSubtitleEye", scene, template) == null, "duplicate matching track rows rejected");
            clear();
            g.DrawImageUnscaled(open, 5, 330);
            g.FillRectangle(Brushes.SlateGray, 61, 329, 17, 19);
            g.DrawLine(Pens.LightGray, 62, 332, 75, 346);
            Check(Call("FindSubtitleEye", scene, template) == null, "obscured eye never counts as closed");
            clear();
            g.DrawEllipse(Pens.White, 64, 142, 10, 6);
            Check(Call("FindSubtitleEye", scene, template) == null, "eye without subtitle track anchor never selected");
        }
    }
    private static void DraftHomeChecks()
    {
        var oldWindow = Field("_homeWindow"); var oldFrame = Field("_homeFrame"); var oldCapture = Field("_captureHome");
        var res = (int[])Call("GetScreenResolution");
        var scope = Call("ParseScope", Scope("本地草稿 / Show A"), res[0], res[1]); var type = scope.GetType();
        var drafts = (List<Tuple<int, int, string>>)Call("ParseCards", "{\"visibleCount\":1,\"drafts\":[" + Card(0) + "]}", scope);
        var box = ((Dictionary<Point,Rectangle>)type.GetField("CardBoxes").GetValue(scope)).Values.First();
        var heading = (Rectangle)type.GetField("HeadingBox").GetValue(scope);
        var originalFrame = new[] {0,0,res[0],res[1],96}; int[] currentFrame = (int[])originalFrame.Clone();
        IntPtr currentWindow = new IntPtr(200); int captures = 0, reads = 0;
        type.GetField("WindowBounds").SetValue(scope, originalFrame); type.GetField("Window").SetValue(scope, new IntPtr(100));
        Set("_draftScope", scope); Set("_drafts", drafts); Set("_stopFlag", false);
        int gen = (int)Field("_operationGeneration");
        using (var scene = new Bitmap(res[0], res[1])) using (var g = Graphics.FromImage(scene)) using (var font = new Font("Arial", 17))
        {
            // Keep the differing glyph inside the measured heading at small CI screen sizes.
            g.Clear(Color.FromArgb(30,30,30)); g.DrawString("Home A",font,Brushes.White,heading.Location);
            g.FillRectangle(Brushes.SteelBlue,box); g.FillEllipse(Brushes.Gold,Rectangle.Inflate(box,-30,-25));
            g.DrawLine(Pens.White,box.Left,box.Top,box.Right,box.Bottom);
            Action<string> title = text => {using(var brush=new SolidBrush(Color.FromArgb(30,30,30)))g.FillRectangle(brush,box.Left,box.Bottom,box.Width,36); g.DrawString(text,font,Brushes.White,box.Left,box.Bottom+2);};
            title("Episode 02");
            using (var stream = new MemoryStream()) {
                scene.Save(stream,ImageFormat.Png);
                Call("RememberDraftAnchors",scope,Convert.ToBase64String(stream.ToArray()),new Rectangle(0,0,res[0],res[1]),96);
            }
            Set("_homeWindow",new Func<IntPtr>(() => currentWindow));
            Set("_homeFrame",new Func<IntPtr,int[]>(window => {reads++; if(window!=currentWindow)throw new InvalidOperationException("old HWND destroyed"); return (int[])currentFrame.Clone();}));
            Func<Rectangle,Bitmap> capture = area => {captures++; area.Offset(-currentFrame[0],-currentFrame[1]); return scene.Clone(area,PixelFormat.Format24bppRgb);};
            Set("_captureHome",capture);
            var point = new Point(drafts[0].Item1,drafts[0].Item2);
            try {
                Call("ValidateDraftQueue"); Check(reads==0,"queue does not dereference destroyed or minimized scan window");
                Check((Point)Call("WaitForDraftHome",drafts[0],gen,3,0.0)==point && captures==6,"same home on a new HWND requires two stable visual checks");
                Check((IntPtr)type.GetField("Window").GetValue(scope)==currentWindow,"confirmed replacement homepage is rebound");
                using (var beforeExport = (Bitmap)scene.Clone()) {
                    var badge = new Rectangle(box.Left + box.Width/2 - 18, box.Top + box.Height/2 - 18, 36, 36);
                    g.FillEllipse(Brushes.Black,badge); g.DrawLines(Pens.White,new[] {new Point(badge.Left+10,badge.Top+18),new Point(badge.Left+16,badge.Top+24),new Point(badge.Left+27,badge.Top+11)});
                    g.FillRectangle(Brushes.Black,box.Left,box.Bottom+22,box.Width,14);
                    g.DrawString("Export succeeded",font,Brushes.White,box.Left,box.Bottom+22);
                    Call("WaitForReturnedHome",drafts[0],gen,3,0.0);
                    Check(true,"export-success cover badge and changed metadata do not block returning home");
                    Reject(()=>Call("WaitForDraftHome",drafts[0],gen,2,0.0),"return-only tolerance cannot authorize clicking a changed cover");
                    title("Episode 03");
                    Reject(()=>Call("WaitForReturnedHome",drafts[0],gen,2,0.0),"returning home still checks the episode name");
                    g.DrawImageUnscaled(beforeExport,0,0);
                }
                currentWindow=new IntPtr(300); currentFrame[0]=-80; currentFrame[1]=40;
                var moved = new Point(point.X-80,point.Y+40);
                Check((Point)Call("WaitForDraftHome",drafts[0],gen,3,0.0)==moved,"new homepage movement translates visual anchors and draft point");
                Check((Point)Call("WaitForDraftHome",drafts[0],gen,3,0.0)==moved && originalFrame.SequenceEqual((int[])type.GetField("WindowBounds").GetValue(scope)),"repeated rebind never translates original coordinates twice");
                int probes=0;
                Set("_homeWindow",new Func<IntPtr>(() => ++probes<=2 ? IntPtr.Zero : currentWindow));
                Check((Point)Call("WaitForDraftHome",drafts[0],gen,5,0.0)==moved,"temporary missing foreground during return-home waits then recovers");
                Set("_homeWindow",new Func<IntPtr>(() => currentWindow));
                Reject(()=>Call("WaitForDraftHome",drafts[0],gen,1,0.0),"one matching frame is insufficient");
                title("Episode 03");
                Reject(()=>Call("WaitForDraftHome",drafts[0],gen,2,0.0),"different draft title with identical cover is rejected");
                title("Episode 02");
                using(var brush=new SolidBrush(Color.FromArgb(30,30,30)))g.FillRectangle(brush,heading);
                g.DrawString("Home B",font,Brushes.White,heading.Location);
                Reject(()=>Call("WaitForDraftHome",drafts[0],gen,2,0.0),"another folder breadcrumb is rejected");
                Reject(()=>Call("WaitForReturnedHome",drafts[0],gen,2,0.0),"return-home tolerance rejects another folder");
                using(var brush=new SolidBrush(Color.FromArgb(30,30,30)))g.FillRectangle(brush,heading);
                g.DrawString("Home A",font,Brushes.White,heading.Location);
                currentFrame[2]+=100;
                Reject(()=>Call("WaitForDraftHome",drafts[0],gen,2,0.0),"resized home is never accepted"); currentFrame[2]-=100;
                currentFrame[4]=144;
                Reject(()=>Call("WaitForDraftHome",drafts[0],gen,2,0.0),"changed DPI cannot reuse draft coordinates"); currentFrame[4]=96;
                Set("_captureHome",new Func<Rectangle,Bitmap>(area=>{var b=new Bitmap(area.Width,area.Height);using(var bg=Graphics.FromImage(b))bg.Clear(Color.FromArgb(30,30,30));return b;}));
                Reject(()=>Call("WaitForDraftHome",drafts[0],gen,2,0.0),"editor and blank loading panels cannot authorize draft clicks");
                Set("_captureHome",capture);
                int frameCalls=0;
                Set("_homeFrame",new Func<IntPtr,int[]>(window=>{if(++frameCalls==2)throw new InvalidOperationException("window closed during capture");return (int[])currentFrame.Clone();}));
                Reject(()=>Call("WaitForDraftHome",drafts[0],gen,2,0.0),"window loss during capture resets stable proof");
                Set("_homeFrame",new Func<IntPtr,int[]>(window=>(int[])currentFrame.Clone()));
                Set("_captureHome",new Func<Rectangle,Bitmap>(area=>{Set("_stopFlag",true);return capture(area);}));
                bool cancelled=false;try {Call("WaitForDraftHome",drafts[0],gen,4,.01);}catch(OperationCanceledException){cancelled=true;}
                Check(cancelled,"F10 interrupts return-home verification before clicking"); Set("_stopFlag",false);
                Set("_captureHome",capture);
                var anchors=(IDictionary)type.GetField("CardAnchors").GetValue(scope);
                var targetAnchors=(Array)anchors[point]; var originalTitle=targetAnchors.GetValue(1);
                var blankTitle=Call("MakeDraftAnchor",scene,new Rectangle(res[0]-box.Width-10,res[1]-80,box.Width,32),new Rectangle(0,0,res[0],res[1]));
                targetAnchors.SetValue(blankTitle,1);
                Reject(()=>Call("WaitForDraftHome",drafts[0],gen,2,0.0),"a weak AI title box alone cannot authorize a draft click");
                for(int n=0;n<2;n++) {
                    var neighbor=new Rectangle(res[0]*(6+n*2)/10,res[1]*2/3,Math.Max(16,res[0]/12),Math.Max(16,res[1]/12));
                    using(var brush=new SolidBrush(n==0?Color.Firebrick:Color.DarkGreen))g.FillRectangle(brush,neighbor);
                    g.DrawLine(Pens.White,neighbor.Left,neighbor.Top,neighbor.Right,neighbor.Bottom);
                    var extra=Array.CreateInstance(targetAnchors.GetType().GetElementType(),2);
                    extra.SetValue(Call("MakeDraftAnchor",scene,neighbor,new Rectangle(0,0,res[0],res[1])),0);
                    anchors[new Point(neighbor.Left+neighbor.Width/2,neighbor.Top+neighbor.Height/2)]=extra;
                }
                Check((Point)Call("WaitForDraftHome",drafts[0],gen,3,0.0)==moved,"unique cover and two matching neighboring cards recover from a weak AI title box");
                targetAnchors.SetValue(originalTitle,1);
                type.GetField("FullWindow").SetValue(scope,true);
                type.GetField("HeadingAnchor").SetValue(scope,null);
                Check((Point)Call("WaitForDraftHome",drafts[0],gen,3,0.0)==moved,"full-window scan confirms cover and title without requiring a heading");
                title("Episode 99");
                Reject(()=>Call("WaitForDraftHome",drafts[0],gen,2,0.0),"full-window scan still rejects a changed episode title");
            } finally {Set("_homeWindow",oldWindow);Set("_homeFrame",oldFrame);Set("_captureHome",oldCapture);Set("_stopFlag",false);}
        }
    }
    private static void ConsecutiveExportHomeChecks()
    {
        Check((bool)Call("ShouldUseMainHome",new[]{2213,1271,334,108,96},new[]{0,0,2560,1400,96}),"export-success toast yields to visible main homepage");
        Check(!(bool)Call("ShouldUseMainHome",new[]{0,0,1469,768,96},new[]{0,0,2560,1400,96}),"full foreground editor cannot be bypassed to reuse homepage coordinates");
        Check(!(bool)Call("ShouldUseMainHome",new[]{2213,1271,334,108,96},new[]{0,0,2560,1400,144}),"notification fallback does not cross display scaling");
        Check(!(bool)Call("ShouldUseMainHome",new[]{2213,1271,334,108,96},new[]{0,0,400,300,96}),"notification cannot fall back to another dialog");
        var oldWindow=Field("_homeWindow"); var oldFrame=Field("_homeFrame"); var oldCapture=Field("_captureHome");
        var oldArea=Field("_homeWorkArea"); var oldScope=Field("_draftScope"); var oldDrafts=Field("_drafts");
        var res=(int[])Call("GetScreenResolution"); var area=new Rectangle(0,0,res[0],res[1]-40);
        var frame=new[]{0,0,area.Width,area.Height,96};
        var scope=Call("ParseScope",Scope("本地草稿 / Show A"),res[0],res[1]);var type=scope.GetType();
        var drafts=(List<Tuple<int,int,string>>)Call("ParseCards","{\"visibleCount\":2,\"drafts\":["+Card(0)+","+Card(1)+"]}",scope);
        var boxes=(Dictionary<Point,Rectangle>)type.GetField("CardBoxes").GetValue(scope);
        var heading=(Rectangle)type.GetField("HeadingBox").GetValue(scope);
        type.GetField("WindowBounds").SetValue(scope,frame);type.GetField("Window").SetValue(scope,new IntPtr(600));
        Set("_draftScope",scope);Set("_drafts",drafts);Set("_stopFlag",false);
        int gen=(int)Field("_operationGeneration");
        using(var scene=new Bitmap(res[0],res[1]))using(var g=Graphics.FromImage(scene))using(var font=new Font("Arial",12)) {
            g.Clear(Color.FromArgb(30,30,30));g.DrawString("Home A",font,Brushes.White,heading.Location);
            int n=0;foreach(var box in boxes.Values) {
                g.FillRectangle(n++==0?Brushes.SteelBlue:Brushes.DarkRed,box);
                g.DrawLine(Pens.White,box.Left,box.Top,box.Right,box.Bottom);
                g.DrawString("Episode "+n,font,Brushes.White,box.Left,box.Bottom+2);
            }
            using(var stream=new MemoryStream()){scene.Save(stream,ImageFormat.Png);Call("RememberDraftAnchors",scope,Convert.ToBase64String(stream.ToArray()),new Rectangle(0,0,res[0],res[1]),96);}
            var actualFrame=new[]{-8,-8,area.Width+16,area.Height+16,96};
            Set("_homeWindow",new Func<IntPtr>(()=>new IntPtr(600)));
            Set("_homeFrame",new Func<IntPtr,int[]>(w=>(int[])actualFrame.Clone()));
            Set("_homeWorkArea",new Func<IntPtr,Rectangle>(w=>area));
            Set("_captureHome",new Func<Rectangle,Bitmap>(r=>scene.Clone(r,PixelFormat.Format24bppRgb)));
            try {
                var first=boxes[new Point(drafts[0].Item1,drafts[0].Item2)];
                g.FillEllipse(Brushes.Black,first.Left+first.Width/2-18,first.Top+first.Height/2-18,36,36);
                g.DrawString("Done",font,Brushes.White,first.Left,first.Bottom+23);
                Call("WaitForReturnedHome",drafts[0],gen,3,0.0);
                Check((Point)Call("WaitForDraftHome",drafts[1],gen,3,0.0)==new Point(drafts[1].Item1,drafts[1].Item2),"completed first episode advances to unchanged next episode across maximized Qt border changes");
                var second=boxes[new Point(drafts[1].Item1,drafts[1].Item2)];
                g.FillRectangle(Brushes.Black,second.Left,second.Bottom+2,second.Width,20);g.DrawString("Episode 9",font,Brushes.White,second.Left,second.Bottom+2);
                Reject(()=>Call("WaitForDraftHome",drafts[1],gen,2,0.0),"changed next episode is rejected after a successful return check");
                actualFrame[2]-=100;
                Reject(()=>Call("WaitForReturnedHome",drafts[0],gen,2,0.0),"actual homepage resize remains rejected");
            } finally {Set("_homeWindow",oldWindow);Set("_homeFrame",oldFrame);Set("_captureHome",oldCapture);Set("_homeWorkArea",oldArea);Set("_draftScope",oldScope);Set("_drafts",oldDrafts);}
        }
    }
    private static void ForkMigrationChecks(string root) {
        string full = "{\"coordinateSpace\":\"normalized_1000\",\"imageWidth\":2560,\"imageHeight\":1440,\"home\":true,\"visibleCount\":13,\"drafts\":[" + string.Join(",", Enumerable.Range(0,13).Select(Card)) + "]}";
        Call("ValidateCoordinateContract", full, new Size(2560,1440));
        var scope = Call("ParseFullWindowCards", full, 2560,1440);
        var cards = (List<Tuple<int,int,string>>)Call("ParseCards",full,scope);
        Check(cards.Count == 13 && cards[12].Item3 == "草稿12", "single pass retains all rows without a heading rectangle");
        Reject(()=>Call("ParseFullWindowCards", full.Replace("\"home\":true", "\"home\":false"),2560,1440), "single pass rejects editor/modal screen");
        Reject(()=>Call("ParseFullWindowCards", full.Replace("\"visibleCount\":13", "\"visibleCount\":14"),2560,1440), "single pass rejects omitted cards");
        Reject(()=>Call("ValidateCoordinateContract", full.Replace("\"normalized_1000\"", "\"unknown\""),new Size(2560,1440)), "single pass never guesses coordinate units");
        Reject(()=>Call("ValidateCoordinateContract", full,new Size(1920,1080)), "single pass rejects stale image dimensions");
        string overlap="{\"home\":true,\"visibleCount\":2,\"drafts\":["+Card(0)+","+Card(0).Replace("\"left\":0","\"left\":1")+"]}";
        Reject(()=>Call("ParseFullWindowCards",overlap,2560,1440),"overlapping thumbnails cannot authorize two clicks");
        var json = new JavaScriptSerializer();
        var dense = Args("home",true,"visibleCount",4,"coordinateSpace","pixels","imageWidth",1000,"imageHeight",1000,
            "drafts", new[] { Args("kind","draft","name","row2-left","bounds",Args("left",10,"right",80,"top",174,"bottom",214)),
              Args("kind","draft","name","row1-right","bounds",Args("left",100,"right",170,"top",130,"bottom",170)),
              Args("kind","draft","name","row1-left","bounds",Args("left",10,"right",80,"top",131,"bottom",171)),
              Args("kind","draft","name","row2-right","bounds",Args("left",100,"right",170,"top",175,"bottom",215)) });
        string denseJson=json.Serialize(dense);
        var denseScope=Call("ParseFullWindowCards",denseJson,1000,1000);
        var denseCards=(List<Tuple<int,int,string>>)Call("ParseCards",denseJson,denseScope);
        Check(string.Join(",",denseCards.Select(c=>c.Item3))=="row1-left,row1-right,row2-left,row2-right","dense rows sort by measured height; pixel values below 1000 stay pixel units");
        Check(denseCards[0].Item1==45,"small pixel positions do not get scaled as normalized coordinates");
        string prompt=(string)Call("SinglePassScanPrompt",new Size(2560,1440),"bad bounds");
        Check(prompt.Contains("bad bounds") && prompt.Contains("imageWidth\":2560") && prompt.Contains("home"),"single-pass corrective prompt carries the current contract");
        Check(NativeWin32.WindowScore(160,28,true,false)>=0,"minimized Jianying remains discoverable");
        Check(NativeWin32.WindowScore(2560,1440,false,false)>NativeWin32.WindowScore(500,300,false,true),"small foreground dialog cannot outweigh main window");
        using(var own=System.Diagnostics.Process.GetCurrentProcess()) Check(NativeWin32.IsLiveProcess(own),"live process is never ignored for subtitle writes");
        using(var exited=System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("cmd.exe","/d /c exit 0"){UseShellExecute=false,CreateNoWindow=true})) {
            exited.WaitForExit(); Check(!NativeWin32.IsLiveProcess(exited),"exited process is not a live editor");
        }
        foreach(var pair in new[]{Tuple.Create("剧第018-02集","18-2"),Tuple.Create("剧18集-03","18-3"),Tuple.Create("剧018-01 (2)","18-1"),Tuple.Create("剧第26集","26")})
            Check((string)Call("ExtractEpisodeToken",pair.Item1)==pair.Item2,"subepisode token "+pair.Item1);
        string folder=Path.Combine(root,"subepisode-rename"); Directory.CreateDirectory(folder);
        File.WriteAllText(Path.Combine(folder,"旧剧18-1.mp4"),"first");File.WriteAllText(Path.Combine(folder,"旧剧18-2.mp4"),"second");
        Call("RegexPreview",folder,"  新剧第1集  "); var plan=(List<Dictionary<string,object>>)Field("_plan");
        Check(plan.Count==2 && (string)plan[0]["new_name"]=="新剧第18-1集.mp4" && (string)plan[1]["new_name"]=="新剧第18-2集.mp4","trimmed template preserves subepisodes without losing a file");
        Check(File.Exists(Path.Combine(folder,"旧剧18-1.mp4")),"subepisode preview never renames files");
        Check((bool)Call("IsCloudPlaceholderTag",0x9000001Au) && (bool)Call("IsCloudPlaceholderTag",0x9000F01Au),"cloud placeholder family accepted");
        Check(!(bool)Call("IsCloudPlaceholderTag",0xA000000Cu) && !(bool)Call("IsCloudPlaceholderTag",0xA0000003u),"symlinks and junctions remain rejected");
    }
    private static string ScanFixtureImage(int width, int height)
    {
        using (var bitmap = new Bitmap(width, height)) using (var stream = new MemoryStream())
        {
            using (var g = Graphics.FromImage(bitmap)) { g.Clear(Color.White); g.FillRectangle(Brushes.Blue, 20, 20, width / 2, height / 2); }
            bitmap.Save(stream, ImageFormat.Png);
            return Convert.ToBase64String(stream.ToArray());
        }
    }

    private static void GeminiScopedScanChecks()
    {
        var json = new JavaScriptSerializer();
        string image = ScanFixtureImage(1000, 600), proof = ScanFixtureImage(1500, 900);
        var captured = new Rectangle(-250, 90, 1500, 900);
        int gen = (int)Field("_operationGeneration");
        Set("_stopFlag", false); Set("_webScan", false);
        Func<string, string> heading = text => {
            var data = json.Deserialize<Dictionary<string,object>>(Scope(text));
            data["coordinateSpace"] = "normalized_1000"; data["imageWidth"] = 1000; data["imageHeight"] = 600;
            return json.Serialize(data);
        };
        Func<string, bool, string> cards = (encoded, web) => {
            Size size = (Size)Call("ImageSize", encoded);
            var data = json.Deserialize<Dictionary<string,object>>("{\"visibleCount\":2,\"drafts\":[" + Card(1) + "," + Card(0) + "]}");
            data["coordinateSpace"] = "normalized_1000"; data["imageWidth"] = size.Width; data["imageHeight"] = size.Height;
            if (web) data["home"] = true;
            return json.Serialize(data);
        };
        var sent = new List<string>();
        Func<string, string, int, bool, string> answer = (prompt, encoded, generation, fallback) => {
            Check(generation == gen && !fallback, "Gemini scan never enables web fallback");
            sent.Add(encoded);
            Check(prompt.Contains(sent.Count == 1 ? "heading" : "visibleCount"), "stage asks for its own result format");
            return sent.Count == 1 ? heading("本地草稿 / 测试") : cards(encoded, false);
        };
        var result = Call("ScanCapturedDrafts", "gemini-fixture", image, proof, captured, 144, gen, answer);
        var scope = result.GetType().GetField("Scope").GetValue(result);
        var drafts = (List<Tuple<int,int,string>>)result.GetType().GetField("Drafts").GetValue(result);
        var box = (Rectangle)scope.GetType().GetField("Box").GetValue(scope);
        Check(sent.Count == 2 && sent[0] == image && sent[1] != image, "Gemini sends full image for scope and only cropped grid for cards");
        var cropSize = (Size)Call("ImageSize", sent[1]);
        Check(cropSize.Width == (int)Math.Round(box.Width * 1000.0 / 1500) && cropSize.Height == (int)Math.Round(box.Height * 600.0 / 900), "crop preserves image scale on a 150 percent display");
        Check(!(bool)scope.GetType().GetField("FullWindow").GetValue(scope) && drafts.Count == 2 && drafts[0].Item3 == "草稿0", "Gemini scoped result keeps complete left-to-right order");
        Check(drafts[0].Item1 == box.Left + (int)(.075 * box.Width) && drafts[0].Item2 == box.Top + (int)(.1 * box.Height), "crop coordinates map once to physical window coordinates");
        var anchors = (IDictionary)scope.GetType().GetField("CardAnchors").GetValue(scope);
        Check(anchors.Contains(new Point(drafts[0].Item1 + captured.X, drafts[0].Item2 + captured.Y)), "proof anchors account for negative desktop origin once");
        var logs = (List<string>)engine.Snapshot()["logs"];
        Check(logs.Any(s => s.Contains("定位草稿区 第1次：已收到回答")) && logs.Any(s => s.Contains("识别草稿卡片 第1次：已收到回答")), "each AI stage logs separate wait duration");

        int calls = 0;
        answer = (prompt, encoded, generation, fallback) => { calls++; return heading("草稿 (0)"); };
        result = Call("ScanCapturedDrafts", "empty", image, proof, captured, 144, gen, answer);
        Check(calls == 1 && ((List<Tuple<int,int,string>>)result.GetType().GetField("Drafts").GetValue(result)).Count == 0, "empty draft heading avoids a second network request");

        calls = 0; var retryImages = new List<string>();
        answer = (prompt, encoded, generation, fallback) => {
            calls++; retryImages.Add(encoded);
            if (calls == 1 || calls == 3) return "{}";
            Check(prompt.Contains("上一次完整回答未通过校验"), "correction request contains failed contract details");
            return calls == 2 ? heading("草稿") : cards(encoded, false);
        };
        Call("ScanCapturedDrafts", "repair", image, proof, captured, 144, gen, answer);
        Check(calls == 4 && retryImages[0] == retryImages[1] && retryImages[2] == retryImages[3] && retryImages[0] != retryImages[2], "each stage retries once against its own image");
        object originalQueue = Field("_queue"), originalScope = Field("_draftScope");
        calls = 0;
        answer = (prompt, encoded, generation, fallback) => { calls++; return calls == 1 ? heading("草稿") : "{}"; };
        Reject(() => Call("ScanCapturedDrafts", "bad-cards", image, proof, captured, 144, gen, answer), "invalid card result exhausts one correction");
        Check(calls == 3 && ReferenceEquals(originalQueue, Field("_queue")) && ReferenceEquals(originalScope, Field("_draftScope")), "failed scan leaves installed queue and anchors intact");
        calls = 0;
        answer = (prompt, encoded, generation, fallback) => { calls++; throw new InvalidOperationException("remote unavailable"); };
        Reject(() => Call("ScanCapturedDrafts", "network", image, proof, captured, 144, gen, answer), "remote failure propagates without a format correction request");
        Check(calls == 1, "no native duplicate retry on transport errors");
        calls = 0;
        answer = (prompt, encoded, generation, fallback) => { calls++; Set("_stopFlag", true); return heading("草稿"); };
        try { Call("ScanCapturedDrafts", "cancel", image, proof, captured, 144, gen, answer); throw new Exception("cancelled scan succeeded"); }
        catch (OperationCanceledException) { Check(calls == 1 && ReferenceEquals(originalQueue, Field("_queue")), "cancellation does not send another stage or publish a queue"); }
        finally { Set("_stopFlag", false); }
        Set("_webScan", true); calls = 0;
        try
        {
            answer = (prompt, encoded, generation, fallback) => { calls++; Check(encoded == image && !fallback, "DeepSeek retains original full-window request"); return cards(encoded, true); };
            result = Call("ScanCapturedDrafts", "deepseek", image, proof, captured, 144, gen, answer);
            scope = result.GetType().GetField("Scope").GetValue(result);
            Check(calls == 1 && (bool)scope.GetType().GetField("FullWindow").GetValue(scope), "DeepSeek remains single-pass");
            calls = 0;
            answer = (prompt, encoded, generation, fallback) => { calls++; Check(fallback == (calls == 2) && encoded == image, "DeepSeek correction forwards configured fallback with same image"); return calls == 1 ? "{}" : cards(encoded, true); };
            Call("ScanCapturedDrafts", "deepseek-retry", image, proof, captured, 144, gen, answer);
            Check(calls == 2, "DeepSeek still permits one correction");
        }
        finally { Set("_webScan", false); }
    }

    [STAThread]
    private static string Png(Bitmap image) {
        using (var stream = new MemoryStream()) { image.Save(stream, ImageFormat.Png); return Convert.ToBase64String(stream.ToArray()); }
    }
    private static void LocalGridChecks(string root) {
        var desktop = new Rectangle(0,0,2560,1400);
        Check((bool)Call("IsCompleteHomeCapture",new[]{-8,-8,2576,1408,96},desktop,desktop),"maximized Qt invisible border does not block local scanning");
        Check(!(bool)Call("IsCompleteHomeCapture",new[]{-80,-8,2648,1408,96},desktop,desktop),"real offscreen content remains rejected");
        Check(!(bool)Call("IsCompleteHomeCapture",new[]{-8,100,1200,800,96},new Rectangle(0,100,1192,800),desktop),"clipped nonmaximized window remains rejected");
        int gen = (int)Field("_operationGeneration");
        var captured = new Rectangle(-1200, 40, 1200, 800);
        var frame = new[] {-1200,40,1200,800,96}; var resolution = new[] {2560,1440};
        using (var scene = new Bitmap(1200,800)) using (var g = Graphics.FromImage(scene)) using (var font = new Font("Arial",12)) {
            g.Clear(Color.FromArgb(28,28,28));
            g.DrawString("Local drafts / Test folder",font,Brushes.White,150,150);
            for(int row=0;row<2;row++)for(int col=0;col<3;col++) {
                int x=150+col*220, y=200+row*250;
                g.FillRectangle(Brushes.SteelBlue,x,y,110,110);
                g.FillEllipse(Brushes.Orange,x+10,y+15,60,60);
                g.DrawString("Episode "+(row*3+col+1),font,Brushes.White,x,y+114);
            }
            string proof=Png(scene);
            var boxes=(List<Rectangle>)Call("DetectDraftCardsLocal",scene);
            Check(boxes.Count==6,"local grid finds two rows without an AI request");
            var anchorScope=Activator.CreateInstance(engine.GetType().GetNestedType("DraftScope",BindingFlags.NonPublic),true);
            var anchorType=anchorScope.GetType();
            anchorType.GetField("Box").SetValue(anchorScope,new Rectangle(0,0,1200,800));
            anchorType.GetField("FullWindow").SetValue(anchorScope,true);
            var aiBoxes=(Dictionary<Point,Rectangle>)anchorType.GetField("CardBoxes").GetValue(anchorScope);
            foreach(var measured in boxes) aiBoxes.Add(new Point(measured.Left+measured.Width/2,measured.Top+measured.Height/2),new Rectangle(measured.Left-2,measured.Top-2,measured.Width+4,measured.Height+24));
            Call("RememberDraftAnchors",anchorScope,proof,new Rectangle(0,0,1200,800),96);
            Check(aiBoxes.Values.SequenceEqual(boxes),"local measurement corrects AI boxes extending into changing export metadata");
            var correctedAnchors=(IDictionary)anchorType.GetField("CardAnchors").GetValue(anchorScope);
            var correctedTitle=((Array)correctedAnchors[aiBoxes.Keys.First()]).GetValue(1);
            var titleBox=(Rectangle)correctedTitle.GetType().GetField("Box").GetValue(correctedTitle);
            Check(titleBox.Bottom<=boxes[0].Bottom+20,"corrected title anchor excludes metadata below the first name line");
            using(var changed=(Bitmap)scene.Clone())using(var cg=Graphics.FromImage(changed)) {
                cg.FillRectangle(Brushes.White,boxes[0].Left,boxes[0].Bottom+23,boxes[0].Width,16);
                using(var a=scene.Clone(titleBox,PixelFormat.Format24bppRgb))using(var b=changed.Clone(titleBox,PixelFormat.Format24bppRgb))
                    Check((bool)Call("SameDraftAnchor",a,b,true),"changed export status does not contaminate the refined name anchor");
            }
            aiBoxes.Remove(aiBoxes.Keys.Last());
            Reject(()=>Call("RefineDraftCardBounds",anchorScope,scene),"a locally verified missing card rejects an incomplete AI queue before export");
            var result=Call("ScanLocalDrafts",proof,captured,96,gen);
            var resultType=result.GetType();
            var drafts=(List<Tuple<int,int,string>>)resultType.GetField("Drafts").GetValue(result);
            Check(drafts.Count==6 && drafts[0].Item1==205 && drafts[3].Item3.Contains("第2行"),"local labels and click centers preserve row order");
            Call("SaveLocalDraftScan",result,proof,frame,resolution);
            Check((bool)engine.Snapshot()["localScanCached"],"saved local coordinates are available after scanning");
            Check(!((List<Dictionary<string,object>>)Call("GetCoordinateTemplateRecords")).Any(t=>(string)t["id"]=="draft_grid_coords.json"),"screenshot cache is never read as an export template");
            var reused=Call("ReuseLocalDraftScan",proof,captured,frame,resolution,gen);
            Check(((List<Tuple<int,int,string>>)reused.GetType().GetField("Drafts").GetValue(reused)).Count==6,"unchanged grid can reuse saved coordinates");
            Call("ReuseLocalDraftScan",proof,new Rectangle(100,50,1200,800),new[]{100,50,1200,800,96},resolution,gen);
            checks++;
            Reject(()=>Call("ReuseLocalDraftScan",proof,captured,new[]{-1200,40,1200,800,144},resolution,gen),"reuse rejects changed DPI");
            Reject(()=>Call("ReuseLocalDraftScan",proof,captured,new[]{-1200,40,1100,800,96},resolution,gen),"reuse rejects resized window");
            Reject(()=>Call("ReuseLocalDraftScan",proof,captured,frame,new[]{1920,1080},gen),"reuse rejects changed monitor resolution");
            using(var changed=(Bitmap)scene.Clone())using(var cg=Graphics.FromImage(changed)) {
                cg.FillRectangle(Brushes.Magenta,160,220,80,65);
                Reject(()=>Call("ReuseLocalDraftScan",Png(changed),captured,frame,resolution,gen),"reuse rejects changed cover despite identical card bounds");
            }
            using(var changed=(Bitmap)scene.Clone())using(var cg=Graphics.FromImage(changed)) {
                using(var bg=new SolidBrush(Color.FromArgb(28,28,28)))cg.FillRectangle(bg,150,312,110,30);
                cg.DrawString("Episode 9",font,Brushes.White,150,314);
                Reject(()=>Call("ReuseLocalDraftScan",Png(changed),captured,frame,resolution,gen),"reuse rejects changed episode name");
            }
            using(var changed=(Bitmap)scene.Clone())using(var cg=Graphics.FromImage(changed)) {
                cg.DrawString("Different folder",font,Brushes.White,150,120);
                Reject(()=>Call("ReuseLocalDraftScan",Png(changed),captured,frame,resolution,gen),"reuse rejects changed folder area");
            }
            using(var changed=(Bitmap)scene.Clone())using(var cg=Graphics.FromImage(changed)) {
                using(var bg=new SolidBrush(Color.FromArgb(28,28,28)))cg.FillRectangle(bg,590,450,120,150);
                Reject(()=>Call("ReuseLocalDraftScan",Png(changed),captured,frame,resolution,gen),"reuse rejects removed cards");
            }
            File.WriteAllText(Path.Combine(root,"draft_grid_coords.json"),"{broken");
            Reject(()=>Call("ReuseLocalDraftScan",proof,captured,frame,resolution,gen),"corrupted coordinate cache cannot create a queue");
            g.Clear(Color.FromArgb(28,28,28));
            Reject(()=>Call("ScanLocalDrafts",Png(scene),captured,96,gen),"empty/loading page cannot create local click targets");
            g.FillRectangle(Brushes.SteelBlue,150,200,110,110);
            Reject(()=>Call("ScanLocalDrafts",Png(scene),captured,96,gen),"square with no title cannot authorize a draft click");
        }
    }
    private static void SubtitleReplacementChecks(string root) {
        var json = new JavaScriptSerializer();
        const string source = "去S吧 SRT SOS s";
        var style = Args("range", new[] { 0, source.Length }, "font", "fixture");
        var subtitle = Args("id", "a", "type", "subtitle",
            "content", json.Serialize(Args("text", source, "styles", new[] { style })),
            "base_content", Args("text", source), "recognize_text", source,
            "words", Args("text", new[] { "去", "S", "吧", "SRT", "SOS", "s" }, "start_time", new[] { 0, 1, 2, 3, 4, 5 }));
        var label = Args("id", "b", "type", "text", "content", "标题 S");
        var segment = Args("material_id", "a", "visible", false, "target_timerange", Args("start", 1200, "duration", 5100));
        var track = Args("type", "text", "segments", new[] { segment, Args("material_id", "b") });
        var draft = Args("tracks", new[] { track }, "materials", Args("texts", new[] { subtitle, label }));
        string folder = Path.Combine(root, "replace-fixture");
        string project = Path.Combine(folder, "episode");
        string unreadable = Path.Combine(folder, "unreadable");
        Directory.CreateDirectory(project);
        Directory.CreateDirectory(unreadable);
        string file = Path.Combine(project, "draft_content.json");
        string malformed = Path.Combine(unreadable, "draft_content.json");
        string original = json.Serialize(draft);
        File.WriteAllText(file, original);
        File.WriteAllText(malformed, "invalid fixture");
        engine.Dispatch("paths", Args("draftDir", folder));
        Reject(() => engine.Dispatch("replace_subtitle_text", Args("find", "", "replacement", "亖")), "empty subtitle find rejected");
        engine.Dispatch("replace_subtitle_text", Args("find", "S", "replacement", "亖"));
        Wait(() => !(bool)engine.Snapshot()["busy"]);
        var modal = (IDictionary)engine.Snapshot()["modal"];
        string preview = (string)modal["message"];
        Check(preview.Contains("去亖吧 SRT SOS s") && preview.Contains("跳过 1 个草稿") && preview.Contains("1 条字幕记录"),
            "preview protects English and reports refused draft");
        Check(File.ReadAllText(file) == original && !Directory.GetFiles(project, "*.bak").Any(), "preview leaves draft bytes untouched");
        engine.Dispatch("modal", Args("id", modal["id"], "confirmed", false));
        Check(File.ReadAllText(file) == original && engine.Snapshot()["modal"] == null, "cancel discards preview");

        var ruleType = typeof(JianYingEngine).GetNestedType("SubtitleReplacement", BindingFlags.NonPublic);
        object rule = Activator.CreateInstance(ruleType, BindingFlags.Instance | BindingFlags.NonPublic, null,
            new object[] { "S", "离开", true }, null);
        Check((int)Call("ReplaceSubtitleText", draft, rule, new List<string>()) == 1, "only referenced subtitle material changed");
        var after = (IDictionary)json.DeserializeObject((string)subtitle["content"]);
        var range = (IList)((IDictionary)((IList)after["styles"])[0])["range"];
        Check((string)after["text"] == "去离开吧 SRT SOS s" && (int)range[1] == source.Length + 1, "custom replacements update style offsets");
        var words = (IDictionary)subtitle["words"];
        Check((string)((IList)words["text"])[1] == "离开" && (int)((IList)words["start_time"])[1] == 1 &&
            (string)label["content"] == "标题 S" && !(bool)segment["visible"] && (int)((IDictionary)segment["target_timerange"])["duration"] == 5100,
            "word timing, track timing, visibility and title preserved");
    }

    public static int Main(string[] args) {
        if (args.Length == 3 && args[0] == "--draft-io") { Console.InputEncoding = new System.Text.UTF8Encoding(false); Console.OutputEncoding = new System.Text.UTF8Encoding(false); return JianYingDraftIO.Worker(args[1], args[2]); }
        if (args.Length == 4 && args[0] == "--draft-io-native") { Console.InputEncoding = new System.Text.UTF8Encoding(false); Console.OutputEncoding = new System.Text.UTF8Encoding(false); return JianYingDraftIO.NativeWorker(args[1], args[2], args[3]); }
        var output = Console.Out;
        Console.SetOut(TextWriter.Synchronized(new StringWriter()));
        string root = Path.Combine(Path.GetTempPath(), "xm-native-test-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try {
            engine = new JianYingEngine(root);
            LocalGridChecks(root);
            GeminiScopedScanChecks();
            ForkMigrationChecks(root);
            ModeWaitAndRenameChecks(root);
            ExportRetryChecks();
            CoordinateModeChecks(root);
            DualExportChecks(root);
            SubtitleReplacementChecks(root);
            string rememberedDrafts = Path.Combine(root, "草稿目录"), rememberedSrt = Path.Combine(root, "字幕目录");
            Directory.CreateDirectory(rememberedDrafts); Directory.CreateDirectory(rememberedSrt);
            engine.Dispatch("paths", Args("draftDir", "\"" + rememberedDrafts + "\"", "subtitleOutput", "  " + rememberedSrt + "  "));
            engine.Close(); engine = new JianYingEngine(root);
            Check((string)engine.Snapshot()["draftDir"] == rememberedDrafts && (string)engine.Snapshot()["subtitleOutput"] == rememberedSrt, "subtitle directories survive engine restart");
            string other = Path.Combine(root, "子文件夹"); Directory.CreateDirectory(other);
            string droppedA = Path.Combine(root, "第1集.mp4"), droppedB = Path.Combine(other, "第1集.mp4");
            File.WriteAllText(droppedA, "a"); File.WriteAllText(droppedB, "b");
            engine.Dispatch("files", Args("files", new[] { droppedA, droppedB }));
            Call("RegexPreview", "", "标题_第1集");
            Check(((List<Dictionary<string, object>>)Field("_plan")).Count == 2, "dropped files across directories retain distinct rename targets");
            engine.Dispatch("files", Args("files", new string[0]));
            var scope = Call("ParseScope", Scope("草稿 (13)"), 1920, 1080);
            string cards = "{\"visibleCount\":13,\"drafts\":[" + string.Join(",", Enumerable.Range(0, 13).Select(Card)) + "]}";
            var parsed = (List<Tuple<int, int, string>>)Call("ParseCards", cards, scope);
            Check(parsed.Count == 13, "all 13 drafts across rows retained");
            Check(Call("ParseScope", Scope("草稿"), 1920, 1080) != null, "heading without count");
            Check(Call("ParseScope", Scope("本地草稿 / 项目"), 1920, 1080) != null, "folder breadcrumb");
            string namedScope = "{\"heading\":{\"text\":\"本地草稿 / 志愿者\",\"box\":{\"left\":95,\"top\":355,\"right\":165,\"bottom\":376}},\"region\":{\"left\":100,\"top\":380,\"right\":620,\"bottom\":517}}";
            var namedScopeParsed = Call("ParseScope", namedScope, 2560, 1400);
            Check(((Rectangle)namedScopeParsed.GetType().GetField("Box").GetValue(namedScopeParsed)).Left == 243, "named header and region keep the leftmost draft despite a small region inset");
            Reject(() => Call("ParseScope", "{\"heading\":{\"text\":\"本地草稿 / 志愿者\",\"box\":[94,355,111,376]},\"region\":[112,380,304,517]}", 2560, 1400), "real transposed DeepSeek response cannot crop out early drafts");
            Reject(() => Call("ParseScope", namedScope.Replace("\"left\":100", "\"left\":300"), 2560, 1400), "region beginning several cards after heading is rejected");
            Check(Call("ParseScope", "```json\r\n" + Scope("本地草稿 / 错睡") + "\r\n```", 2531, 1422) != null, "Gemini fenced Chinese folder breadcrumb");
            Check(Call("ParseScope", Scope("本地草稿 / 错睡").Replace("\"top\":200,\"left\":150,\"bottom\":230,\"right\":300", "\"top\":333,\"left\":50,\"bottom\":345,\"right\":70").Replace("\"top\":240,\"left\":150,\"bottom\":800,\"right\":800", "\"top\":345,\"left\":50,\"bottom\":444,\"right\":391"), 2531, 1422) != null, "screenshot response geometry accepted");
            Reject(() => Call("ParseScope", Scope("错睡"), 2531, 1422), "folder name alone cannot authorize clicks");
            Reject(() => Call("ParseScope", Scope("专业升级"), 2531, 1422), "promotional cards above drafts excluded");
            Reject(() => Call("ParseScope", Scope("开始创作"), 1920, 1080), "feature section rejected");
            Reject(() => Call("ParseScope", Scope("草稿").Replace("\"top\":240", "\"top\":100"), 1920, 1080), "region above heading rejected");
            Reject(() => Call("ParseCards", cards.Replace("\"visibleCount\":13", "\"visibleCount\":8"), scope), "incomplete count rejected");
            Reject(() => Call("ParseCards", cards.Replace("\"visibleCount\":13", "\"visibleCount\":13.1"), scope), "fractional count rejected");
            Reject(() => Call("ParseCards", "{\"drafts\":[" + Card(0).Replace("\"right\":150", "\"right\":0") + "]}", scope), "reversed bounds rejected");
            string impossibleRow = "{\"coordinateSpace\":\"normalized_1000\",\"imageWidth\":2248,\"imageHeight\":802,\"visibleCount\":1,\"drafts\":[{\"kind\":\"draft\",\"name\":\"亡妻归来45\",\"bounds\":{\"left\":1091,\"top\":2,\"right\":1148,\"bottom\":140}}]}";
            try { Call("ParseCards", impossibleRow, scope); throw new Exception("out-of-range DeepSeek card accepted"); }
            catch (InvalidOperationException ex) { Check(ex.Message.Contains("left") && ex.Message.Contains("1091") && ex.Message.Contains("0–1000"), "out-of-range DeepSeek coordinates identify the invalid field and value"); }
            var folders = (List<Tuple<int, int, string>>)Call("ParseCards", "{\"drafts\":[" + Card(0).Replace("\"draft\"", "\"folder\"") + "]}", scope);
            Check(folders.Count == 0, "folder tiles excluded");
            using (var image = new Bitmap(500, 400)) using (var stream = new MemoryStream()) {
                image.Save(stream, ImageFormat.Png);
                string proof = Convert.ToBase64String(stream.ToArray());
                var thinHeading = Call("ParseScope", Scope("草稿").Replace("\"bottom\":230", "\"bottom\":201"), 500, 400);
                try { Call("RememberDraftAnchors", thinHeading, proof, new Rectangle(0, 0, 500, 400), 96); throw new Exception("thin heading accepted"); }
                catch (InvalidOperationException error) { Check(error.Message.Contains("草稿标题定位框太小"), "thin heading gives a repairable scan error"); }
                var thinCard = Call("ParseScope", Scope("草稿"), 500, 400);
                Call("ParseCards", "{\"drafts\":[" + Card(0).Replace("\"right\":150", "\"right\":1") + "]}", thinCard);
                try { Call("RememberDraftAnchors", thinCard, proof, new Rectangle(0, 0, 500, 400), 96); throw new Exception("thin card accepted"); }
                catch (InvalidOperationException error) { Check(error.Message.Contains("草稿卡片缩略图或名称区域太小"), "thin card gives a repairable scan error"); }
            }
            string pixelCard = "{\"coordinateSpace\":\"pixels\",\"imageWidth\":800,\"imageHeight\":400,\"visibleCount\":1,\"drafts\":[{\"kind\":\"draft\",\"name\":\"像素草稿\",\"bounds\":{\"left\":80,\"top\":40,\"right\":240,\"bottom\":120}}]}";
            string normalizedCard = pixelCard.Replace("pixels", "normalized_1000").Replace("\"left\":80", "\"left\":100").Replace("\"top\":40", "\"top\":100").Replace("\"right\":240", "\"right\":300").Replace("\"bottom\":120", "\"bottom\":300");
            Check(((List<Tuple<int,int,string>>)Call("ParseCards", pixelCard, scope))[0].Equals(((List<Tuple<int,int,string>>)Call("ParseCards", normalizedCard, scope))[0]), "pixel coordinates below 1000 are not mistaken for normalized coordinates");
            Call("ValidateCoordinateContract", pixelCard, new Size(800,400)); checks++;
            Reject(() => Call("ValidateCoordinateContract", pixelCard, new Size(1600,800)), "AI screenshot dimensions cannot silently change click coordinates");
            Reject(() => Call("ValidateCoordinateContract", cards, new Size(800,400)), "ambiguous coordinate units require AI correction");
            foreach (bool scanCards in new[] {false,true}) {
                string prompt = (string)Call("ScanPrompt",scanCards,new Size(1735,821),"缺少 coordinateSpace");
                string example = prompt.Substring(prompt.IndexOf('{'),prompt.LastIndexOf('}')-prompt.IndexOf('{')+1);
                Call("ValidateCoordinateContract",example,new Size(1735,821)); checks++;
                Check(prompt.Contains("result 内") && prompt.Contains("上一次完整回答未通过校验：缺少 coordinateSpace"),"both scan phases put the complete coordinate contract inside the result and repair exact omissions");
                if(scanCards)Check(prompt.Contains("第二行") && prompt.Contains("不得均分图片宽度"),"OCR text order cannot be used as draft layout");
            }
            Call("ValidateCoordinateContract",pixelCard.Replace("800,","800.0,"),new Size(800,400));checks++;
            Reject(()=>Call("ValidateCoordinateContract",pixelCard.Replace("\"imageWidth\":800","\"imageWidth\":true"),new Size(800,400)),"non-numeric image sizes rejected");
            Reject(()=>Call("ValidateCoordinateContract",pixelCard.Replace("\"imageHeight\":400,",""),new Size(800,400)),"missing image dimensions cannot silently use defaults");
            Check(((Point)Call("TranslatePoint", new Point(400,300), new[] { 100,100,1200,800,144 }, new[] { -200,150,1200,800,144 })) == new Point(100,350), "window movement translated once including negative desktop origin");
            var translated = new object[] { new Point(2426,16), new[] {-8,-8,2576,1408,96}, new[] {960,373,640,646,96}, Point.Empty };
            Check(!(bool)Call("TryTranslatePoint", translated) && (Point)translated[3] == new Point(2426,16), "previous export dialog cannot be mistaken for the next editor window");
            translated[2] = new[] {12,22,2576,1408,96};
            Check((bool)Call("TryTranslatePoint", translated) && (Point)translated[3] == new Point(2446,46), "next editor window becomes usable after the transient dialog clears");
            var workArea = new Rectangle(0,0,2560,1400);
            var maximized = new object[] { "export", new Point(2426,16), new[] {-8,-8,2576,1408,96}, new[] {0,0,2560,1400,96}, workArea, Point.Empty };
            Check((bool)Call("TryTranslateButtonPoint", maximized) && (Point)maximized[5] == new Point(2426,16), "same visible maximized editor accepts borderless Qt frame without moving the button");
            maximized[3] = new[] {0,0,2400,1300,96};
            Check(!(bool)Call("TryTranslateButtonPoint", maximized), "a genuinely resized editor is still rejected");
            maximized[0] = "confirm"; maximized[3] = new[] {0,0,2560,1400,96};
            Check(!(bool)Call("TryTranslateButtonPoint", maximized), "modal button never inherits maximized editor tolerance");
            maximized[0] = "draft_close"; maximized[1] = new Point(2539,18);
            Check((bool)Call("TryTranslateButtonPoint", maximized) && (Point)maximized[5] == new Point(2539,18), "fourth step tolerates invisible maximized borders");
            maximized[3] = new[] {0,0,2560,1400,144};
            Check(!(bool)Call("TryTranslateButtonPoint", maximized), "fourth step still rejects changed DPI");
            Check((bool)Call("ShouldMaximizeEditor", "export", new[] {-8,-8,2576,1408,96}, new[] {640,360,1469,768,96}, workArea), "restored editor is maximized before using recorded export coordinate");
            Check(!(bool)Call("ShouldMaximizeEditor", "export", new[] {-8,-8,2576,1408,96}, new[] {960,336,640,720,96}, workArea), "export modal is never maximized as an editor");
            Check((bool)Call("ShouldUseMainEditor", "export", new[] {2213,1271,334,108,96}, new[] {640,360,1469,768,96}, false), "tiny Jianying foreground popup yields to the visible editor");
            Check((bool)Call("ShouldUseMainEditor", "draft_close", new[] {2213,1271,334,108,96}, new[] {0,0,2560,1400,96}, false), "closing a finished draft resolves the editor beneath a small completion popup");
            Check((bool)Call("ShouldUseMainEditor", "export", new[] {0,0,2560,1400,96}, new[] {640,360,1469,768,96}, true), "draft home in foreground yields to the opened editor");
            Check(!(bool)Call("ShouldUseMainEditor", "confirm", new[] {960,336,640,720,96}, new[] {0,0,2560,1400,96}, false), "export confirmation modal is not replaced by the editor");
            Check(!(bool)Call("ShouldUseMainEditor", "export", new[] {2213,1271,334,108,96}, new[] {2213,1271,334,108,96}, false), "tiny popup alone cannot authorize an export click");
            Reject(() => Call("TranslatePoint", Point.Empty, new[] {0,0,1200,800,96}, new[] {0,0,1600,900,96}), "resized draft grid rejected");
            Reject(() => Call("TranslatePoint", Point.Empty, new[] {0,0,1200,800,96}, new[] {0,0,1200,800,144}), "changed monitor DPI rejected");
            using(var templateImage = new Bitmap(81,25)) using(var scene = new Bitmap(105,49)) using(var tg = Graphics.FromImage(templateImage)) using(var sg = Graphics.FromImage(scene)) {
                tg.Clear(Color.FromArgb(25,25,25)); tg.DrawLine(Pens.White,31,5,49,19); tg.DrawLine(Pens.White,31,19,49,5);
                sg.Clear(Color.FromArgb(25,25,25)); sg.DrawImageUnscaled(templateImage,18,8);
                var match = (Point?)Call("MatchButton",templateImage,scene);
                Check(match.HasValue && match.Value == new Point(58,20), "recorded dark button matches with a local position correction");
                Check((bool)Call("LegacyButtonReady","wait_close",templateImage), "legacy dark close button recognized even when center pixel is dark");
                sg.Clear(Color.White);
                Check(Call("MatchButton",templateImage,scene)==null && !(bool)Call("LegacyButtonReady","wait_close",scene), "unrelated solid bright panel cannot mark export complete");
                sg.Clear(Color.FromArgb(30,210,210));
                Check((bool)Call("LegacyButtonReady","return_home",scene) && !(bool)Call("LegacyButtonReady","wait_close",scene), "return-home button does not count as completed export close button");
                tg.Clear(Color.Black); sg.Clear(Color.Black);
                Check(Call("MatchButton",templateImage,scene)==null, "featureless background never matches a recorded button");
            }
            using(var hover = new Bitmap(41,25)) using(var plain = new Bitmap(41,25)) using(var scene = new Bitmap(65,49))
            using(var hg = Graphics.FromImage(hover)) using(var pg = Graphics.FromImage(plain)) using(var sg = Graphics.FromImage(scene)) {
                hg.Clear(Color.FromArgb(190,32,32)); pg.Clear(Color.FromArgb(26,26,26));
                foreach (var g in new[] {hg, pg}) { g.DrawLine(Pens.White,16,7,24,15); g.DrawLine(Pens.White,16,15,24,7); }
                sg.Clear(Color.FromArgb(26,26,26)); sg.DrawImageUnscaled(plain,12,12);
                Check(Call("MatchDraftCloseButton",hover,scene) != null, "red hovered close icon matches its non-hovered dark appearance");
                sg.Clear(Color.FromArgb(26,26,26)); sg.DrawLine(Pens.White,28,24,36,24);
                Check(Call("MatchDraftCloseButton",hover,scene) == null, "minimize icon cannot match the close icon");
                sg.Clear(Color.White);
                Check(Call("MatchDraftCloseButton",hover,scene) == null, "flat bright scene cannot match close icon");
            }
            using (var hover = new Bitmap(35,25)) using (var scene = new Bitmap(46,42))
            using (var hg = Graphics.FromImage(hover)) using (var sg = Graphics.FromImage(scene)) {
                hg.Clear(Color.FromArgb(190,32,32)); sg.Clear(Color.FromArgb(21,21,21));
                for (int row = 0; row < 10; row++) {
                    int diagonal = Math.Min(row, 9 - row);
                    hover.SetPixel(13 + diagonal, 8 + row, Color.White);
                    hover.SetPixel(22 - diagonal, 8 + row, Color.White);
                    scene.SetPixel(24 + diagonal, 13 + row, Color.White);
                    scene.SetPixel(33 - diagonal, 13 + row, Color.White);
                    if (diagonal < 4) {
                        hover.SetPixel(14 + diagonal, 8 + row, Color.Silver);
                        hover.SetPixel(21 - diagonal, 8 + row, Color.Silver);
                    }
                }
                var located = (Point?)Call("MatchDraftCloseButton",hover,scene);
                Check(located.HasValue && Math.Abs(located.Value.X - 29) <= 2 && Math.Abs(located.Value.Y - 17) <= 2,
                    "screen-edge search resolves a thinner unhovered close icon");
            }
            var multiline = (List<Tuple<int, int, string>>)Call("ParseCards", "{\"drafts\":[" + Card(0).Replace("草稿0", "草稿\n0") + "]}", scope);
            Check(multiline[0].Item3 == "草稿 0", "Gemini literal newline normalized");
            string validResult = "{\"coordinateSpace\":\"normalized_1000\",\"imageWidth\":800,\"imageHeight\":400,\"drafts\":[]}";
            Check((string)Call("JsonBody", "The previous JSON was incomplete: {\"drafts\":[{}\nFinal result:\n```json\n" + validResult + "\n```") == validResult,
                "Gemini explanation and malformed earlier block do not corrupt the final complete result");
            Set("_draftScope", scope); Set("_drafts", parsed);
            var res = (int[])Call("GetScreenResolution");
            Set("_draftScope", Call("ParseScope", Scope("草稿 (13)"), res[0], res[1]));
            Set("_drafts", (List<Tuple<int, int, string>>)Call("ParseCards", cards, Field("_draftScope")));
            Call("ValidateDraftQueue"); checks++;
            Set("_drafts", new List<Tuple<int, int, string>> { Tuple.Create(0, 0, "feature") });
            Reject(() => Call("ValidateDraftQueue"), "out of region export rejected");
            // Crop the original captured image, even if another window is now on screen.
            using (var bmp = new Bitmap(100, 100)) using (var g = Graphics.FromImage(bmp)) using (var ms = new MemoryStream()) {
                g.Clear(Color.Red); g.FillRectangle(Brushes.Blue, 50, 0, 50, 100); bmp.Save(ms, ImageFormat.Png);
                string cropped = (string)Call("CaptureCropJpegBase64", Convert.ToBase64String(ms.ToArray()), new Rectangle(100, 0, 100, 200), 200, 200);
                using (var bytes = new MemoryStream(Convert.FromBase64String(cropped))) using (var image = new Bitmap(bytes)) Check(image.Width == 50 && image.Height == 100 && image.GetPixel(25, 50).B > 200, "crop uses original image and scales correctly");
            }
            DraftHomeChecks();
            ConsecutiveExportHomeChecks();
            UseFakeRecording();
            engine.Dispatch("wizard", Args());
            Check(((IDictionary)engine.Snapshot()["recordingProgress"])["stage"].Equals("preparing"), "recording preparing protocol");
            Record(true, true);
            Check(((IDictionary)engine.Snapshot()["recordingProgress"])["stage"].Equals("retry") && Field("_recState").Equals("export"), "failed hide remains retryable");
            Record(false, false); Record(false, false); Record(false, false);
            Check(!(bool)engine.Snapshot()["recording"] && (bool)engine.Snapshot()["coordinatesReady"], "F8 completes template without foreground focus");
            Check(((IDictionary)engine.Snapshot()["recordingProgress"])["completed"].Equals(3), "recording completion count");
            string template = (string)engine.Snapshot()["templateId"];
            engine.Dispatch("wizard", Args()); Call("OnKeyF8"); Wait(() => Field("_recordingCapture") != null);
            Call("OnKeyF10"); Wait(() => Field("_recordingCapture") == null);
            Check(((IDictionary)engine.Snapshot()["recordingProgress"])["stage"].Equals("cancelled"), "F10 cancels pending capture");
            Check(engine.Snapshot()["templateId"].Equals(template), "cancel retains previous template");
            Set("_exportMode", "wait_close"); engine.Dispatch("wizard", Args());
            string[] recordingSteps = { "export", "confirm", "close_btn", "draft_close" };
            for (int i=0;i<recordingSteps.Length;i++) {
                var state=(IDictionary)engine.Snapshot()["recordingProgress"];
                Check(Field("_recState").Equals(recordingSteps[i]) && state["step"].Equals(recordingSteps[i]), "F8 advances directly to the correct coordinate");
                Check(state["current"].Equals(i+1) && state["completed"].Equals(i) && state["total"].Equals(4), "four-step card counts remain consistent");
                Check(state["skipAvailable"].Equals(false) && !Convert.ToString(state["message"]).Contains("F9"), "recording never requires F9");
                if(i==2) {
                    Record(false,true);
                    Check(Field("_recState").Equals("close_btn") && ((IDictionary)engine.Snapshot()["recordingProgress"])["completed"].Equals(2), "failed close-button capture retries without consuming a step");
                }
                if(i==3) {
                    Set("_readCursor", new Func<Point>(() => new Point(500,350)));
                    Record(false,false);
                    Check(Field("_recState").Equals("draft_close") && Convert.ToString(engine.Snapshot()["recordingError"]).Contains("坐标相同"), "duplicate last step stays retryable rather than saving a broken template");
                    UseFakeRecording();
                }
                Record(false, false);
            }
            Check(((IDictionary)engine.Snapshot()["recordingProgress"])["completed"].Equals(4), "four-step recording completes");
            Check(!(bool)engine.Snapshot()["recording"] && (bool)engine.Snapshot()["coordinatesReady"], "four F8 captures save a usable template");
            var recorded=(Dictionary<string,int[]>)Field("_coords");
            Check(recorded["popup_close"]==null && recordingSteps.All(step=>recorded[step]!=null), "wait-close template records only its four required buttons");
            Check(((Dictionary<string,string>)Field("_buttonImages")).ContainsKey("close_btn") && ((Dictionary<string,string>)Field("_buttonImages")).ContainsKey("draft_close"), "four-F8 recording captures both closing buttons without an F9 step");
            Reject(() => Call("ValidateRecordedStep", "draft_close", new Point(recorded["close_btn"][0],recorded["close_btn"][1]), recorded), "duplicate closing coordinates rejected before save or export");
            string savedPath=Convert.ToString(Field("_activeTemplatePath")),savedBytes=File.ReadAllText(savedPath);
            Check((bool)Call("LoadCoordinateTemplate",savedPath) && (bool)Call("ModeCoordsReady","wait_close"), "four-step template reloads with the existing schema");
            Check(((Dictionary<string,string>)Field("_buttonImages")).Count==2 && ((Dictionary<string,int[]>)Field("_coordinateFrames")).Count==4,"button images and window anchors survive reload");
            Call("LoadAutomationTemplate", Args());
            Check(((Dictionary<string,string>)Field("_buttonImages")).Count==0 && ((Dictionary<string,int[]>)Field("_coordinateFrames")).Count==0,"legacy template clears stale visual data");
            Call("LoadCoordinateTemplate", savedPath);
            engine.Dispatch("wizard",Args()); Record(false,false); Record(false,false); Record(false,false); Call("OnKeyF10");
            Check(File.ReadAllText(savedPath)==savedBytes && Convert.ToString(Field("_activeTemplatePath"))==savedPath, "cancelling before fourth F8 preserves the previous template");
            Call("BeginExportProgress", 1, "return_home", parsed, (Dictionary<string, int[]>)Field("_coords"));
            Call("ExportStep", 1, "草稿1", true);
            Set("_exportActive", true); Call("StopOperation", "F10");
            Call("FinishExportProgress", "return_home", new OperationCanceledException());
            var export = (IDictionary)engine.Snapshot()["exportProgress"];
            Check(export["stage"].Equals("cancelled") && export["total"].Equals(12) && export["completed"].Equals(1), "export interrupted counts retained");
            Check(Convert.ToString(export["message"]).Contains("F10") && Convert.ToString(export["message"]).Contains("仍由剪映处理"), "background exports explained");
            Set("_exportActive", false);
            // A changed file cannot be renamed using an obsolete preview.
            string media = Path.Combine(root, "第1集.mp3"); File.WriteAllText(media, "before");
            Call("RegexPreview", root, "作品第1集"); File.AppendAllText(media, "changed");
            Reject(() => Call("ValidateRenamePlan", false), "stale rename preview rejected");
            var json = new JavaScriptSerializer();
            var subtitle = (IDictionary)json.DeserializeObject("{\"materials\":{\"texts\":[{\"id\":\"sub\",\"type\":\"subtitle\",\"content\":{\"text\":\"Mr. Harris, wait... ¡Sí!\"}},{\"id\":\"title\",\"type\":\"text\",\"content\":{\"text\":\"Title\"}}]},\"tracks\":[{\"type\":\"text\",\"segments\":[{\"material_id\":\"sub\",\"target_timerange\":{\"start\":1250000,\"duration\":2000000}}]},{\"type\":\"text\",\"segments\":[{\"material_id\":\"title\"}]}]}");
            var lines = (List<string>)Call("ExtractSubtitleLines", subtitle);
            Check(lines.Count == 4 && lines[1] == "00:00:01,250 --> 00:00:03,250" && lines[2] == "Mr. Harris, wait... ¡Sí!", "subtitle punctuation and timing preserved; title excluded");
            Check(Call("SetSubtitleTracksHidden", subtitle, true).Equals(1), "only subtitle track hidden");
            string draftRoot = Path.Combine(root, "draft"); string timeline = Path.Combine(draftRoot, "Timelines", "one"); Directory.CreateDirectory(timeline);
            string first = Path.Combine(draftRoot, "draft_content.json"), second = Path.Combine(timeline, "draft_content.json");
            string originalJson = json.Serialize(subtitle); File.WriteAllText(first, originalJson); File.WriteAllText(second, originalJson);
            var copies = (List<Tuple<string, IDictionary>>)Call("FindSubtitleJsons", draftRoot);
            Check(copies.Count == 2, "root and timeline both loaded");
            Call("SetSubtitleTracksHidden", copies[0].Item2, false); Call("SetSubtitleTracksHidden", copies[1].Item2, false);
            Set("_stopFlag", false);
            int generation = (int)Field("_operationGeneration");
            File.SetAttributes(second, FileAttributes.ReadOnly);
            bool writeFailed = false;
            try { Call("SaveSubtitleJsons", copies, generation); } catch { writeFailed = true; }
            finally { File.SetAttributes(second, FileAttributes.Normal); }
            Check(writeFailed && File.ReadAllText(first) == originalJson && File.ReadAllText(second) == originalJson, "partial subtitle write rolls back all copies");
            Call("SaveSubtitleJsons", copies, generation);
            Check(File.ReadAllText(first) != originalJson && Directory.GetFiles(draftRoot, "*.bak").Length > 0, "successful subtitle update retains backup");
            Check((bool)Call("SameJson", json.DeserializeObject("{\"a\":1,\"b\":[true]}"), json.DeserializeObject("{\"b\":[true],\"a\":1.0}")), "verification ignores key ordering and equivalent numbers");
            Check(!(bool)Call("SameJson", json.DeserializeObject("{\"a\":1}"), json.DeserializeObject("{\"a\":2}")), "verification detects changed values");
            var libs = new[] { Path.Combine(root, "11.7.5", "videoeditor.dll"), Path.Combine(root, "11.6.5", "videoeditor.dll") };
            Check(JianYingDraftIO.OrderLibraries(libs, "").SequenceEqual(new[] { libs[1], libs[0] }), "verified compatible 11.6.5 interface is tried before restricted 11.7.5 interface");
            Check(JianYingDraftIO.CompatibilityRoot(Path.Combine(root,"XM","resources","jianying"),null)==Path.Combine(root,"XM","data","draft-compat"),"portable compatibility runtime found without launcher environment");
            Check(JianYingDraftIO.CompatibilityRoot(root,Path.Combine(root,"custom-profile"))==Path.Combine(root,"custom-profile","draft-compat"),"explicit independent profile retains own compatibility directory");
            string runtime = Path.Combine(root,"runtime"); Directory.CreateDirectory(runtime);
            string dll = Path.Combine(runtime,"videoeditor.dll"); File.WriteAllText(dll,"fixture");
            string fixtureHash; using(var sha=System.Security.Cryptography.SHA256.Create()) fixtureHash=BitConverter.ToString(sha.ComputeHash(File.ReadAllBytes(dll))).Replace("-","").ToLowerInvariant();
            var runtimeFiles=Args("videoeditor.dll",Args("sha256",fixtureHash,"size",new FileInfo(dll).Length));
            File.WriteAllText(Path.Combine(runtime,"runtime.json"),json.Serialize(Args("files",runtimeFiles)));
            JianYingDraftIO.VerifyCompatibilityRuntime(dll,()=>{}); checks++;
            File.WriteAllText(dll,"changed"); File.SetLastWriteTimeUtc(dll,DateTime.UtcNow.AddSeconds(1));
            Reject(()=>JianYingDraftIO.VerifyCompatibilityRuntime(dll,()=>{}),"changed runtime rejected even after a previous verification");
            runtimeFiles["missing.dll"]=Args("sha256",fixtureHash,"size",7);
            File.WriteAllText(Path.Combine(runtime,"runtime.json"),json.Serialize(Args("files",runtimeFiles)));
            Reject(()=>JianYingDraftIO.VerifyCompatibilityRuntime(dll,()=>{}),"copying only the main DLL cannot masquerade as a complete compatibility runtime");
            runtimeFiles.Remove("missing.dll");runtimeFiles["../escape.dll"]=Args("sha256",fixtureHash,"size",7);
            File.WriteAllText(Path.Combine(runtime,"runtime.json"),json.Serialize(Args("files",runtimeFiles)));
            Reject(()=>JianYingDraftIO.VerifyCompatibilityRuntime(dll,()=>{}),"runtime manifest cannot traverse outside its directory");
            var attempts = new List<string>();
            string selected = null;
            Func<string, string, string, Action, string, IDictionary> compatible = (mode, file, input, cancel, lib) => {
                attempts.Add(Path.GetFileName(Path.GetDirectoryName(lib)) + ":" + mode);
                if (lib == libs[0]) throw new InvalidOperationException("error 6");
                return Args("subtitle", "¡Sí! 中文字幕");
            };
            var readResult = JianYingDraftIO.RequestWithLibraries("read", first, null, () => {}, libs, compatible, lib => selected = lib);
            Check(selected == libs[1] && Convert.ToString(readResult["subtitle"]) == "¡Sí! 中文字幕" && attempts.SequenceEqual(new[] {"11.7.5:read", "11.6.5:read"}), "new interface failure falls back without changing Unicode");
            attempts.Clear();
            JianYingDraftIO.RequestWithLibraries("write", first, "{}", () => {}, libs, compatible, null);
            Check(attempts.SequenceEqual(new[] {"11.7.5:read", "11.6.5:read", "11.6.5:write"}), "writes only through successfully read library");
            int writeCalls = 0;
            Reject(() => JianYingDraftIO.RequestWithLibraries("write", first, "{}", () => {}, libs, (mode, file, input, cancel, lib) => {
                if (mode == "write") { writeCalls++; throw new InvalidOperationException("readback failed after write"); }
                return Args("ok", true);
            }, null), "write failure bubbles up for transactional rollback");
            Check(writeCalls == 1, "write failure never retries a second library");
            int cancelledCalls = 0; bool cancelled = false;
            try { JianYingDraftIO.RequestWithLibraries("read", first, null, () => {}, libs, (mode, file, input, cancel, lib) => { cancelledCalls++; throw new OperationCanceledException(); }, null); }
            catch (OperationCanceledException) { cancelled = true; }
            Check(cancelled && cancelledCalls == 1, "cancellation never triggers fallback");
            int invalidCalls = 0;
            Reject(() => JianYingDraftIO.RequestWithLibraries("write", first, "[]", () => {}, libs, (mode, file, input, cancel, lib) => { invalidCalls++; return Args(); }, null), "invalid write JSON rejected before native IO");
            Check(invalidCalls == 0, "invalid JSON does not start any worker");
            string failureMessage="";
            try { JianYingDraftIO.RequestWithLibraries("read",first,null,()=>{},new[] {libs[0]},(mode,file,input,cancel,lib)=>{throw new InvalidOperationException("错误 6");},null); }
            catch(InvalidOperationException ex){ failureMessage=ex.Message; }
            Check(failureMessage.Contains("未检测到 11.6.5") && failureMessage.Contains("无需回退"),"11.7.5-only machines receive a missing-component repair instruction");
            output.WriteLine("Native compatibility checks passed: " + checks);
            return 0;
        } catch (Exception ex) { output.WriteLine(ex.ToString()); return 1; }
        finally { if (engine != null) engine.Close(); Console.SetOut(output); foreach (var file in Directory.GetFiles(root, "*", SearchOption.AllDirectories)) File.SetAttributes(file, FileAttributes.Normal); Directory.Delete(root, true); }
    }
}
