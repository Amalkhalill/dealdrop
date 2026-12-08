import { mergeDeal } from './realtimeClient.js';

// Instant updates from a live "deal" event: change the numbers on screen now, the reload then confirms them.
// Single deal page:   data = { deal }          list pages: data = { data: [deal, ...], total }
export function patchSingleDeal(patch) {
  return (event) => {
    if (event.type !== 'deal') return;
    patch((data) => (data.deal && data.deal.id === event.data.id ? { ...data, deal: mergeDeal(data.deal, event.data) } : data));
  };
}

export function patchDealList(patch) {
  return (event) => {
    if (event.type !== 'deal') return;
    patch((data) => (Array.isArray(data.data)
      ? { ...data, data: data.data.map((d) => (d.id === event.data.id ? mergeDeal(d, event.data) : d)) }
      : data));
  };
}
