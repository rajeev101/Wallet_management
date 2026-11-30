export function createNotificationInbox({ container, load, markRead, clear, onChange, onError }) {
  let active = true;
  let generation = 0;
  let observer;
  const pending = new Set();
  const refresh = async () => {
    const requestId = ++generation;
    try {
      const data = await load();
      if (active && requestId === generation) onChange({
        notifications: data.notifications || [],
        unreadCount: data.unreadCount ?? (data.notifications || []).filter(item => item.isRead !== true).length,
      });
    } catch (error) { if (active && requestId === generation) onError(error); }
  };
  const read = async ids => {
    const unreadIds = ids.filter(id => !pending.has(id));
    if (!unreadIds.length) return;
    unreadIds.forEach(id => pending.add(id));
    generation += 1;
    try {
      await markRead(unreadIds);
      generation += 1;
      if (active) await refresh();
    } catch (error) { if (active) onError(error); }
    finally { unreadIds.forEach(id => pending.delete(id)); }
  };
  const observe = () => {
    observer?.disconnect();
    const list = container.querySelector('.notification-list');
    if (!list) return;
    observer = new IntersectionObserver(entries => {
      const ids = entries.filter(entry => entry.isIntersecting && entry.intersectionRatio >= 0.5)
        .map(entry => entry.target.dataset.notificationId).filter(Boolean);
      void read(ids);
    }, { root: list, threshold: 0.5 });
    list.querySelectorAll('[data-notification-id]').forEach(element => observer.observe(element));
  };
  const mutations = new MutationObserver(observe);
  mutations.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-notification-id'] });
  observe();
  void refresh();
  const timer = setInterval(refresh, 5000);
  return {
    clear: async () => {
      generation += 1;
      await clear();
      generation += 1;
      if (active) onChange({ notifications: [], unreadCount: 0 });
    },
    stop: () => { active = false; generation += 1; clearInterval(timer); observer?.disconnect(); mutations.disconnect(); },
  };
}