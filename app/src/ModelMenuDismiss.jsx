export function useModelMenuDismiss(open, close) {
  const root = i.useRef(null);
  i.useEffect(() => {
    if (!open) return;
    const outside = event => { if (root.current && !root.current.contains(event.target)) close(false); };
    const escape = event => { if (event.key === 'Escape') { close(false); root.current?.querySelector('.model-add-button')?.focus(); } };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', escape); };
  }, [open, close]);
  return root;
}
