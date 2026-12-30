using System;
using System.IO;
using XM.Native;

// Compile with Infrastructure.cs, JianyingMcp.cs, and System.Web.Extensions.dll.
// --live requires the local connector and queries the editor without opening a draft.
internal static class JianyingMcpTests {
    static void Require(bool ok, string failure) {
        if (!ok) throw new Exception(failure);
    }
    static void Main(string[] args) {
        TestLocalSubtitles();
        using (var client = new JianyingMcp()) {
            bool rejected = false;
            try { client.Call(J.Obj("action", "submit_task")).GetAwaiter().GetResult(); }
            catch (Exception e) { rejected = e.Message.Contains("不支持"); }
            Require(rejected, "Unexpected tool access");
            bool missing = false;
            try { client.Call(J.Obj("action", "subtitles")).GetAwaiter().GetResult(); }
            catch (Exception e) { missing = e.Message.Contains("读取当前草稿"); }
            Require(missing, "Missing project reference");
            if (args.Length == 0 || args[0] != "--live") return;
            var status = client.Call(J.Obj("action", "status")).GetAwaiter().GetResult();
            Require(J.Num(status, "toolCount") >= 3, "Missing required tools");
            bool staleRejected = false;
            try {
                client.Call(J.Obj("action", "open", "projectId", "missing-test-project", "confirmationId", "stale")).GetAwaiter().GetResult();
            } catch (Exception e) { staleRejected = e.Message.Contains("确认已失效"); }
            Require(staleRejected, "Invalid switch ticket was accepted");
            var state = client.Call(J.Obj("action", "state")).GetAwaiter().GetResult();
            Require(J.Get(state, "ready") is bool && J.Get(state, "durationUs") is long, "Invalid state");
            var page = J.Obj("action", "list", "pageSize", 2);
            object first = client.Call(page).GetAwaiter().GetResult();
            Require(J.Arr(J.Get(first, "projects")).Length <= 2, "Invalid page size");
            if (J.Bool(first, "hasMore")) {
                page["cursor"] = J.Str(first, "nextCursor");
                var second = client.Call(page).GetAwaiter().GetResult();
                var found = J.Arr(J.Get(second, "projects"));
                Require(found.Length > 0 && J.Str(found[0], "id") != J.Str(J.Arr(J.Get(first, "projects"))[0], "id"), "Next page failed");
            }
            var none = client.Call(J.Obj("action", "list", "query", "测试" + Guid.NewGuid().ToString("N"))).GetAwaiter().GetResult();
            Require(J.Arr(J.Get(none, "projects")).Length == 0, "Search filter failed");
            Console.WriteLine("version {0}, tools {1}, projects {2}, ready {3}, durationUs {4}, pagination {5}",
                J.Str(status, "version"), J.Num(status, "toolCount"), J.Num(first, "totalMatched"),
                J.Bool(state, "ready"), J.Num(state, "durationUs"), J.Bool(first, "hasMore"));
        }
    }
    static void Reject(Action read) {
        try { read(); }
        catch (InvalidOperationException e) { Require(e.Message.Contains("SRT"), "Missing fallback"); return; }
        throw new Exception("Unexpected subtitle read");
    }
    static void TestLocalSubtitles() {
        var root = Path.Combine(Path.GetTempPath(), "xm-mcp-srt-" + Guid.NewGuid().ToString("N"));
        var index = Path.Combine(root, "root_meta_info.json");
        var file = Path.Combine(root, "Timelines", "TL1", "draft_content.json");
        try {
            var entry = J.Obj("draft_id", "PROJECT", "draft_fold_path", root);
            J.Save(index, J.Obj("all_draft_store", new[] { entry }));
            var texts = new[] {
                J.Obj("id", "m1", "type", "subtitle", "content", J.Encode(J.Obj("text", "第一句"))),
                J.Obj("id", "m2", "recognize_text", "第二句"),
                J.Obj("id", "m3", "type", "text", "content", "标题")
            };
            Func<string, long, object> clip = (id, start) => J.Obj("material_id", id,
                "target_timerange", J.Obj("start", start, "duration", 1000000));
            J.Save(file, J.Obj("duration", 4000000, "id", "TL1", "materials", J.Obj("texts", texts),
                "tracks", new[] { J.Obj("type", "text", "segments", new[] {
                    clip("m2", 2123456), clip("m3", 0), clip("m1", 250000), clip("m1", 250000) }) }));
            var original = J.FileHash(file);
            string srt = JianyingMcp.ReadLocalSubtitles(index, "project", "tl1", 4000000).Replace("\r", "");
            Require(srt == "1\n00:00:00,250 --> 00:00:01,250\n第一句\n\n2\n00:00:02,123 --> 00:00:03,123\n第二句\n\n", "SRT conversion");
            Reject(() => JianyingMcp.ReadLocalSubtitles(index, "other", "tl1", 4000000));
            Reject(() => JianyingMcp.ReadLocalSubtitles(index, "project", "wrong", 4000000));
            Reject(() => JianyingMcp.ReadLocalSubtitles(index, "project", "tl1", 8000000));
            Require(J.FileHash(file) == original, "Draft changed");
            File.WriteAllText(file, "unreadable");
            Reject(() => JianyingMcp.ReadLocalSubtitles(index, "project", "tl1", 4000000));
        } finally {
            if (Directory.Exists(root)) Directory.Delete(root, true);
        }
    }
}
