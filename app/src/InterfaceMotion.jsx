export function useInterfaceMotion(route) {
  i.useLayoutEffect(() => {
    const content = document.querySelector('.main-content');
    if (!content || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const targets = route === 'workspace'
      ? [...content.querySelectorAll(':scope > .page-header, .bos-workspace-stage-bar')]
      : [...content.children].flatMap(node =>
      node.matches('.bos-web-ai') || node.querySelector('.bos-web-ai-slot')
        ? [...node.querySelectorAll('.bos-web-ai-bar')]
        : [node]);
    const animations = targets.filter(node => node.getClientRects().length).map(node => {
      const animation = node.animate([
        { opacity: 0, translate: '0 6px' },
        { opacity: 1, translate: '0 0' },
      ], {
        duration: 280,
        easing: 'cubic-bezier(.22,1,.36,1)',
      });
      animation.id = 'xm-reveal';
      return animation;
    });
    return () => animations.forEach(animation => animation.cancel());
  }, [route]);
}

export function useViewScroll(view, setView) {
  const current = i.useRef(view);
  const saved = i.useRef(new Map());
  i.useLayoutEffect(() => {
    if (current.current === view) return;
    current.current = view;
    document.querySelector('.main-scroll')?.scrollTo({ top: saved.current.get(view) ?? 0, behavior: 'instant' });
  }, [view]);
  return i.useCallback(next => {
    if (next === current.current) return;
    const scroller = document.querySelector('.main-scroll');
    if (scroller) saved.current.set(current.current, scroller.scrollTop);
    setView(next);
  }, [setView]);
}
