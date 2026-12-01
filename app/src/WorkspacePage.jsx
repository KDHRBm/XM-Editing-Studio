import { ScriptAutomation } from './ScriptAutomation.jsx';

// Keep the editor and music index mounted when another page is open.
export function WorkspacePage({ active, providers, automation, onNavigate }) {
  const visited = i.useRef(false);
  const root = i.useRef(null);
  if (active) visited.current = true;
  const editor = i.useMemo(() => <ScriptAutomation active={active} providers={providers} automation={automation} onNavigate={onNavigate} />, [active, providers, automation, onNavigate]);
  i.useEffect(() => {
    if (!active) root.current?.querySelectorAll('audio').forEach(audio => { if (!audio.paused) audio.pause(); });
  }, [active]);
  return <section ref={root} className="bos-workspace" hidden={!active}>{visited.current ? editor : null}</section>;
}
