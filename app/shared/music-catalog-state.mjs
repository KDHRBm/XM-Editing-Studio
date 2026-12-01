export function requireMusicCatalog(catalog) {
  if (!catalog || !Array.isArray(catalog.tracks) || !Array.isArray(catalog.directories)) throw new Error('音乐库尚未就绪，请等待加载完成或刷新音乐库。');
  if (catalog.loading) throw new Error('音乐库正在扫描，请等待完成后再分析。');
  if (catalog.error || catalog.directories.some(folder => folder.error)) throw new Error('音乐库读取失败，请检查共享目录或磁盘连接后刷新。已保存的目录和推荐会保留。');
  return catalog;
}

const catalogs = new WeakMap();
export function watchMusicCatalog(api, listener) {
  if (!api || typeof api.getMusicLibrary !== 'function') {
    listener.onError('音乐库接口尚未就绪，请重新打开剪辑台。'); listener.onLoading(false);
    return () => {};
  }
  let shared = catalogs.get(api);
  if (!shared) {
    shared = { listeners: new Set(), catalog: null, loading: true, received: false, error: '', live: true };
    catalogs.set(api, shared);
    const publish = catalog => {
      shared.catalog = catalog; shared.loading = false; shared.error = '';
      for (const item of shared.listeners) { item.onCatalog(catalog); item.onLoading(false); }
    };
    shared.stop = api.onMusicLibraryChanged?.(catalog => {
      if (!shared.live) return;
      shared.received = true; publish(catalog);
    });
    Promise.resolve().then(() => api.getMusicLibrary())
      .then(catalog => { if (shared.live && !shared.received) publish(catalog); })
      .catch(error => {
        if (!shared.live || shared.received) return;
        shared.error = error.message || '无法读取音乐库，请刷新重试。';
        for (const item of shared.listeners) item.onError(shared.error);
      }).finally(() => {
        shared.loading = false;
        if (shared.live) for (const item of shared.listeners) item.onLoading(false);
      });
  }
  shared.listeners.add(listener);
  if (shared.catalog) listener.onCatalog(shared.catalog);
  if (shared.error) listener.onError(shared.error);
  listener.onLoading(shared.loading);
  return () => {
    shared.listeners.delete(listener);
    if (!shared.listeners.size) { shared.live = false; shared.stop?.(); catalogs.delete(api); }
  };
}
