import { useState } from 'react';
import { Link } from '../lib/router.jsx';
import { discountPercent, formatMoney, formatDateTime } from '../lib/format.js';
import { Countdown } from './Countdown.jsx';
import { DealBadge, Icon, ProgressBar } from './ui.jsx';

// Deal picture, or a coloured tile with the first letters if there is no picture (or it fails to load).
export function DealImage({ deal, className = '' }) {
  const [failed, setFailed] = useState(false);
  const hue = [...String(deal.id)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  if (!deal.image_url || failed) {
    return (
      <div className={`deal-image deal-image-fallback ${className}`} style={{ '--hue': hue }} aria-hidden="true">
        <span>{deal.title.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase()}</span>
      </div>
    );
  }
  return <img className={`deal-image ${className}`} src={deal.image_url} alt="" loading="lazy" onError={() => setFailed(true)} />;
}

export function DealCard({ deal, onGoLive }) {
  const off = discountPercent(deal.original_price, deal.deal_price);
  const sold = deal.total_stock - deal.available_stock;
  return (
    <Link to={`/deals/${deal.id}`} className="card deal-card">
      <div className="deal-media">
        <DealImage deal={deal} />
        <div className="deal-media-top">
          <DealBadge status={deal.status} />
          {off > 0 && <span className="discount">-{off}%</span>}
        </div>
      </div>
      <div className="deal-body">
        <h3 className="deal-title">{deal.title}</h3>
        <div className="price-row">
          <span className="price">{formatMoney(deal.deal_price)}</span>
          <span className="price-old">{formatMoney(deal.original_price)}</span>
        </div>

        {deal.status === 'SCHEDULED' && (
          <div className="deal-meta">
            <Icon name="clock" size={16} />
            <span>Goes live in <Countdown to={deal.go_live_at} onDone={onGoLive} /></span>
          </div>
        )}
        {deal.status === 'LIVE' && (
          <div className="deal-stock">
            <ProgressBar value={sold} max={deal.total_stock} tone={deal.available_stock <= Math.max(2, deal.total_stock * 0.15) ? 'danger' : 'brand'} />
            <small><strong>{deal.available_stock}</strong> of {deal.total_stock} left · max {deal.per_customer_limit} each</small>
          </div>
        )}
        {deal.status === 'SOLD_OUT' && <div className="deal-meta"><Icon name="alert" size={16} /><span>All {deal.total_stock} units are reserved</span></div>}
        {deal.status === 'ENDED' && <div className="deal-meta"><Icon name="clock" size={16} /><span>Ended {formatDateTime(deal.ends_at)}</span></div>}
      </div>
    </Link>
  );
}

export function DealCardSkeleton() {
  return (
    <div className="card deal-card" aria-hidden="true">
      <div className="deal-media skeleton" />
      <div className="deal-body">
        <div className="skeleton skeleton-line" style={{ width: '70%' }} />
        <div className="skeleton skeleton-line" style={{ width: '40%' }} />
        <div className="skeleton skeleton-line" style={{ width: '90%' }} />
      </div>
    </div>
  );
}
