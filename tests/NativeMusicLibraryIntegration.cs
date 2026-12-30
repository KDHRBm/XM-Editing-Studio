using System;
using System.IO;
using System.Linq;
using XM.Native;
namespace XM.Native {
    internal sealed partial class StudioHost {
        // This fixture has no UI window; keep scans/persistence real and suppress view notifications.
        internal StudioHost(string testProfile) { DataDir = testProfile; Exiting = true; InitLibrary(); }
        internal object TestConnect(string[] folders) { return ConnectMusicFolders(folders).GetAwaiter().GetResult(); }
        internal object TestCatalog() { return ReadLibrary().GetAwaiter().GetResult(); }
        internal object TestRefresh() { return RefreshLibrary().GetAwaiter().GetResult(); }
        internal string TestMusicTitle(string file) { return MusicTitle(file); }
        internal object TestAddFolders(params string[] folders) { return AddQuickFolders(folders).GetAwaiter().GetResult(); }
        internal object TestRemoveFolder(string id) { return QuickLaunch("removeFolder",id).GetAwaiter().GetResult(); }
    }
}
internal static class NativeMusicLibraryIntegration {
    static void Check(bool value, string message) { if (!value) throw new Exception(message); }
    static void CheckFolders(string root,string profile) {
        string file=Path.Combine(profile,"quick-launch.json"),first=Path.Combine(root,"草稿 空格");Directory.CreateDirectory(first);
        J.Save(file,J.Obj("folders",new[]{J.Obj("id","existing","path",first,"name","自定义名称")},"selected","E:\\JianyingPro.exe","keep","fixture"));
        using(var host=new StudioHost(profile)) {
            string[] folders=Enumerable.Range(0,8).Select(n=>Path.Combine(root,"快捷目录"+n)).ToArray();
            foreach(string folder in folders)Directory.CreateDirectory(folder);
            var added=J.Arr(J.Get(host.TestAddFolders(first.ToUpperInvariant()+"\\",folders[0],folders[0]+"\\"),"folders"));
            Check(added.Length==2&&J.Str(added[0],"id")=="existing"&&J.Str(added[0],"name")=="自定义名称","Duplicates preserve existing ID and display name");
            Check(J.Str(J.Read(file,null),"selected")=="E:\\JianyingPro.exe"&&J.Str(J.Read(file,null),"keep")=="fixture","Other quick settings are preserved");
            string saved=File.ReadAllText(file),ordinary=Path.Combine(root,"not-a-folder.txt");File.WriteAllText(ordinary,"keep");
            foreach(string invalid in new[]{ordinary,Path.Combine(root,"missing"),"relative", "C:relative", "\\root-relative"}) {
                try {host.TestAddFolders(folders[1],invalid);throw new Exception("Invalid folder accepted");}catch(IOException){}
                Check(File.ReadAllText(file)==saved,"Invalid mixed drop must not partially persist");
            }
            Check(J.Arr(J.Get(host.TestAddFolders(folders[1]),"folders")).Length==3,"Failed drops must not mutate in-memory settings");
            added=J.Arr(J.Get(host.TestAddFolders(folders.Skip(2).Take(5).ToArray()),"folders"));Check(added.Length==8,"Eight shortcuts are supported");
            saved=File.ReadAllText(file);
            try{host.TestAddFolders(folders[7]);throw new Exception("Ninth shortcut accepted");}catch(IOException){}
            Check(saved==File.ReadAllText(file),"Overflow leaves saved data unchanged");
            Check(J.Arr(J.Get(host.TestAddFolders(first),"folders")).Length==8,"Repeat drop at capacity succeeds without duplication");
            host.TestRemoveFolder("existing");Check(Directory.Exists(first),"Removing shortcut must not delete folder");
        }
        using(var host=new StudioHost(profile))Check(J.Arr(J.Get(host.TestAddFolders(first),"folders")).Length==8,"Shortcuts survive host restart");
    }
    [STAThread] static int Main() {
        string root=Path.Combine(Path.GetTempPath(),"xm-library-"+Guid.NewGuid().ToString("N"));
        try {
            string version=Path.Combine(root,"JianyingPro","11.8.0");
            string[] installs={Path.Combine(root,"JianyingPro")};
            Check(StudioHost.ShouldStopJianyingProcess("JianyingPro",Path.Combine(version,"JianyingPro.exe"),installs),"Jianying editor is included");
            Check(StudioHost.ShouldStopJianyingProcess("JianyingProTray",Path.Combine(version,"JianyingProTray.exe"),installs),"Jianying tray is included");
            Check(StudioHost.ShouldStopJianyingProcess("VEDetector",Path.Combine(version,"VEDetector.exe"),installs),"Jianying detector is included");
            Check(StudioHost.ShouldStopJianyingProcess("vebun",Path.Combine(version,"vebun.exe"),installs),"Jianying runtime is included");
            Check(StudioHost.ShouldStopJianyingProcess("parfait_crash_handler",Path.Combine(version,"parfait_crash_handler.exe"),installs),"Jianying crash handler is included");
            Check(!StudioHost.ShouldStopJianyingProcess("vebun",Path.Combine(root,"Other","vebun.exe"),installs),"Unrelated runtime remains untouched");
            foreach (string action in new[] { "extract", "fonts", "unhide", "restore_punctuation", "split_long_subtitles" })
                Check(StudioHost.SubtitleActionNeedsClose(action),"Subtitle action closes Jianying: "+action);
            foreach (string action in new[] { "status", "stop", "paths", "modal", "scan", "export", "rename" })
                Check(!StudioHost.SubtitleActionNeedsClose(action),"Non-subtitle action leaves Jianying running: "+action);
            Check(!StudioHost.ShouldStopJianyingProcess("VEDetector",Path.Combine(root,"Other","VEDetector.exe"),installs),"Unrelated detector remains untouched");
            Check(!StudioHost.ShouldStopJianyingProcess("JianYingEngine",Path.Combine(version,"JianYingEngine.exe"),installs),"XM export engine remains untouched");
            string music=Path.Combine(root,"中文 音乐库"), nested=Path.Combine(music,"剧情"), profile=Path.Combine(root,"profile");
            Directory.CreateDirectory(nested); Directory.CreateDirectory(profile);
            File.WriteAllText(Path.Combine(music,"紧张.mp3"),"fixture"); File.WriteAllText(Path.Combine(nested,"温暖.wav"),"fixture");
            File.WriteAllText(Path.Combine(music,"notes.txt"),"ignored");
            using(var host=new StudioHost(profile)) {
                Check(host.TestMusicTitle("音乐"+new string('字',245)+".mp3").Length==240,"Long filenames fit the analysis title limit");
                Check(host.TestMusicTitle(".mp3")==".mp3","Extension-only filenames retain a usable title");
                var catalog=host.TestConnect(new[]{music,nested});
                Check(J.Arr(J.Get(catalog,"tracks")).Length==2,"Recursive music scanning deduplicates overlapping roots");
                catalog=host.TestConnect(new[]{music.ToUpperInvariant()+"\\"});
                Check(J.Arr(J.Get(catalog,"directories")).Length==2,"Repeat drop cannot add duplicate libraries");
                string saved=File.ReadAllText(Path.Combine(profile,"music-library.json"));
                try {host.TestConnect(new[]{music,Path.Combine(root,"missing")});throw new Exception("Missing folder was accepted");}catch(IOException){}
                Check(File.ReadAllText(Path.Combine(profile,"music-library.json"))==saved,"Invalid drop leaves persisted configuration unchanged");
                File.WriteAllText(Path.Combine(nested,"新音乐.flac"),"fixture");
                Check(J.Arr(J.Get(host.TestConnect(new[]{music}),"tracks")).Length==3,"Repeat drop rescans newly added music");
            }
            string indexFile=Path.Combine(profile,"music-library-index.json");
            var lastIndex=J.Get(J.Read(indexFile,null),"catalog");
            Check(J.Arr(J.Get(lastIndex,"tracks")).Length==3,"Successful scan writes the reusable index");
            File.WriteAllText(Path.Combine(nested,"启动后新增.mp3"),"fixture");
            using(var host=new StudioHost(profile)) {
                var firstCatalog=host.TestCatalog();
                int firstCount=J.Arr(J.Get(firstCatalog,"tracks")).Length;
                Check(firstCount==3 || firstCount==4,"Startup exposes the cached catalog or an already completed refresh");
                Check(J.Arr(J.Get(host.TestRefresh(),"tracks")).Length==4,"Background refresh discovers new files");
            }
            string crowded=Path.Combine(root,"crowded"), secondary=Path.Combine(root,"E music");
            Directory.CreateDirectory(crowded); Directory.CreateDirectory(secondary);
            for(int n=0;n<5000;n++)File.WriteAllText(Path.Combine(crowded,n.ToString("D4")+".mp3"),"fixture");
            File.WriteAllText(Path.Combine(secondary,"E盘歌曲.mp3"),"fixture");
            using(var host=new StudioHost(Path.Combine(root,"fair-profile"))) {
                var catalog=host.TestConnect(new[]{crowded,secondary});
                var directories=J.Arr(J.Get(catalog,"directories"));
                Check(J.Arr(J.Get(catalog,"tracks")).Length==5000,"Music catalog retains the global limit");
                Check((int)J.Num(directories[1],"count")==1,"A later music folder receives an index slot");
                Check(J.Arr(J.Get(catalog,"tracks")).Any(track=>J.Str(track,"title")=="E盘歌曲"),"Later drive music remains available");
            }
            CheckFolders(root,profile);
            Console.WriteLine("Native music recursion and shortcut drop persistence passed"); return 0;
        } finally {if(Directory.Exists(root))Directory.Delete(root,true);}
    }
}
