import { useEffect, useState } from 'react';
import { ExternalLink, History, Star } from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useAuth } from '@/auth/AuthContext';
import { Modal } from '@/components/ui/Modal';
import { Button, Input, Select, StatusPill } from '@/components/ui/primitives';
import { useAsync } from '@/hooks/useAsync';
import { dateOnly, dateTime, money, percent, quantity } from '@/lib/format';
import {
  getCompetitorPriceHistory,
  listProducts,
  reviewCompetitorMatch,
} from '@/mocks/api';

export interface CompetitorDetailItem {
  id: string;
  title: string;
  marketplaceCode: string;
  competitorName: string;
  externalItemId: string;
  sourceUrl: string | null;
  sourceType: string;
  sourceName: string;
  listedPrice: number | null;
  effectivePrice: number | null;
  soldCount: number | null;
  rating: number | null;
  shopRating?: number | null;
  confidence: number;
  skuCode: string | null;
  matchStatus: string | null;
  verdict: string | null;
  isOutlier: boolean;
  fakeSaleWarning: boolean;
  observedAt: string;
}

const MATCH_LABELS: Record<string, { label: string; tone: 'success' | 'warning' | 'neutral' }> = {
  AUTO_MATCHED: { label: 'Khớp tự động', tone: 'success' },
  MANUALLY_MATCHED: { label: 'Đã duyệt tay', tone: 'success' },
  NEEDS_REVIEW: { label: 'Chờ duyệt SKU', tone: 'warning' },
  REJECTED: { label: 'Chưa khớp SKU', tone: 'neutral' },
};

export function CompetitorDetailModal({
  item,
  onClose,
  onUpdated,
}: {
  item: CompetitorDetailItem | null;
  onClose: () => void;
  onUpdated?: () => void;
}) {
  const { has } = useAuth();
  const canWrite = has('competitor.write');
  const [selectedSku, setSelectedSku] = useState('');
  const [reason, setReason] = useState('Xác minh thủ công đúng SKU sản phẩm.');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const history = useAsync(
    () => (item ? getCompetitorPriceHistory(item.id) : Promise.resolve([])),
    [item?.id],
  );

  const products = useAsync(
    () =>
      item && item.matchStatus === 'NEEDS_REVIEW' && canWrite
        ? listProducts({ pageSize: 100 }).then((r) => r.data)
        : Promise.resolve([]),
    [item?.id, item?.matchStatus, canWrite],
  );

  useEffect(() => {
    setActionError(null);
    setSelectedSku(item?.skuCode && item.skuCode !== '—' ? item.skuCode : '');
  }, [item?.id, item?.skuCode]);

  if (!item) return null;

  const eff = item.effectivePrice ?? item.listedPrice;
  const discount =
    item.listedPrice && eff && item.listedPrice > eff
      ? (item.listedPrice - eff) / item.listedPrice
      : null;
  const matchInfo = MATCH_LABELS[item.matchStatus ?? ''] ?? {
    label: item.matchStatus || 'Không rõ',
    tone: 'neutral' as const,
  };
  const hasExternalUrl = Boolean(item.sourceUrl && item.sourceUrl.startsWith('https://'));

  async function handleReview(decision: 'APPROVE' | 'REJECT') {
    if (!item) return;
    if (decision === 'APPROVE' && !selectedSku) {
      setActionError('Vui lòng chọn SKU ERP để gắn.');
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      await reviewCompetitorMatch(item.id, {
        decision,
        skuCode: decision === 'APPROVE' ? selectedSku : undefined,
        reason: reason || 'Cập nhật từ giao diện quản trị',
      });
      onUpdated?.();
      onClose();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Không cập nhật được trạng thái.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={Boolean(item)}
      onClose={onClose}
      width="lg"
      title="Chi tiết dữ liệu sản phẩm đối thủ"
      description={`${item.marketplaceCode} · Mã SP: ${item.externalItemId}`}
      footer={
        <>
          {hasExternalUrl ? (
            <a
              href={item.sourceUrl!}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-9 items-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface px-3 text-xs font-medium text-primary hover:bg-surface-subtle"
            >
              Mở trang sản phẩm trên sàn
              <ExternalLink className="size-3.5" aria-hidden="true" />
            </a>
          ) : null}
          <Button variant="secondary" size="sm" onClick={onClose}>
            Đóng
          </Button>
        </>
      }
    >
      <div className="max-h-[70vh] space-y-4 overflow-y-auto pr-1">
        <div>
          <p className="text-sm font-semibold leading-snug text-ink">{item.title}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
            <StatusPill tone="neutral">{item.marketplaceCode}</StatusPill>
            <StatusPill tone="neutral">
              {item.sourceType} · {item.sourceName}
            </StatusPill>
            <StatusPill tone={matchInfo.tone}>{matchInfo.label}</StatusPill>
            {item.isOutlier ? <StatusPill tone="danger">Outlier</StatusPill> : null}
            {item.fakeSaleWarning ? <StatusPill tone="warning">Giảm ≥50%</StatusPill> : null}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-[var(--radius-control)] border border-border bg-surface-subtle p-3">
            <p className="text-[11px] text-muted">Giá bán hiệu lực</p>
            <p className="tnum mt-1 text-sm font-semibold text-ink">{money(eff)}</p>
          </div>
          <div className="rounded-[var(--radius-control)] border border-border bg-surface-subtle p-3">
            <p className="text-[11px] text-muted">Giá niêm yết gốc</p>
            <p className="tnum mt-1 text-sm font-medium text-muted">
              {money(item.listedPrice)}
              {discount != null ? ` (-${percent(discount, 0)})` : ''}
            </p>
          </div>
          <div className="rounded-[var(--radius-control)] border border-border bg-surface-subtle p-3">
            <p className="text-[11px] text-muted">Đã bán / Đánh giá</p>
            <p className="tnum mt-1 flex items-center gap-1.5 text-sm font-medium text-ink">
              <span>{item.soldCount != null ? quantity(item.soldCount) : '—'}</span>
              {item.rating != null ? (
                <span className="inline-flex items-center gap-0.5 text-xs text-warning">
                  <Star className="size-3 fill-current" aria-hidden="true" />
                  {item.rating}
                </span>
              ) : null}
            </p>
          </div>
          <div className="rounded-[var(--radius-control)] border border-border bg-surface-subtle p-3">
            <p className="text-[11px] text-muted">Shop / Tin cậy</p>
            <div className="mt-1 flex items-center gap-1.5">
              <p className="truncate text-xs font-medium text-ink" title={item.competitorName}>
                {item.competitorName}
              </p>
              {item.shopRating != null ? (
                <span
                  className="inline-flex shrink-0 items-center gap-0.5 text-xs font-medium text-warning"
                  title="Đánh giá uy tín Shop"
                >
                  <Star className="size-3 fill-current" aria-hidden="true" />
                  {item.shopRating}
                </span>
              ) : null}
            </div>
            <p className="tnum text-[11px] text-muted">
              {percent(item.confidence, 0)} · {dateTime(item.observedAt)}
            </p>
          </div>
        </div>

        <div className="rounded-[var(--radius-control)] border border-border p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-ink">
              SKU ERP liên kết:{' '}
              <span className="font-mono text-primary">
                {item.skuCode && item.skuCode !== '—' ? item.skuCode : 'Chưa gắn SKU'}
              </span>
            </span>
            <span className="text-muted">ID sàn: {item.externalItemId}</span>
          </div>
          {item.verdict ? <p className="mt-1 text-muted">Nhận định: {item.verdict}</p> : null}
        </div>

        {item.matchStatus === 'NEEDS_REVIEW' && canWrite ? (
          <div className="space-y-2 rounded-[var(--radius-control)] border border-warning/40 bg-warning/5 p-3 text-xs">
            <p className="font-semibold text-ink">Duyệt ghép SKU thủ công (NEEDS_REVIEW)</p>
            <div className="grid gap-2 sm:grid-cols-2">
              <Select
                value={selectedSku}
                onChange={(e) => setSelectedSku(e.target.value)}
                aria-label="Chọn SKU ERP"
              >
                <option value="">-- Chọn SKU ERP --</option>
                {(products.data ?? []).map((p) => (
                  <option key={p.id} value={p.skuCode}>
                    {p.skuCode} — {p.name}
                  </option>
                ))}
              </Select>
              <Input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Lý do duyệt / từ chối…"
                aria-label="Lý do duyệt"
              />
            </div>
            {actionError ? <p className="text-danger">{actionError}</p> : null}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => handleReview('APPROVE')} disabled={busy}>
                Xác nhận ghép SKU
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => handleReview('REJECT')}
                disabled={busy}
              >
                Đánh dấu chưa khớp
              </Button>
            </div>
          </div>
        ) : null}

        <div className="rounded-[var(--radius-control)] border border-border p-3">
          <div className="mb-2 flex items-center justify-between">
            <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
              <History className="size-3.5 text-primary" aria-hidden="true" />
              Lịch sử biến động giá ({history.data?.length ?? 0} điểm ngày)
            </p>
          </div>
          {history.loading ? (
            <p className="py-4 text-center text-xs text-muted">Đang tải lịch sử giá…</p>
          ) : !history.data || history.data.length === 0 ? (
            <p className="py-2 text-xs text-muted">Chưa có điểm lịch sử nào.</p>
          ) : (
            <div className="space-y-3">
              {history.data.length >= 2 ? (
                <div className="h-40 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={history.data}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                      <XAxis
                        dataKey="recordedDate"
                        tick={{ fontSize: 10 }}
                        tickFormatter={(d) => dateOnly(String(d))}
                      />
                      <YAxis
                        tick={{ fontSize: 10 }}
                        width={68}
                        tickFormatter={(v) => `${Math.round(Number(v) / 1000)}k`}
                      />
                      <Tooltip
                        formatter={(v) => [money(Number(v)), 'Giá']}
                        labelFormatter={(d) => dateOnly(String(d))}
                      />
                      <Line
                        type="monotone"
                        dataKey="price"
                        stroke="#1D4ED8"
                        strokeWidth={2}
                        dot={history.data.length <= 20}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              ) : null}
              <div className="max-h-36 overflow-y-auto rounded border border-border">
                <table className="w-full text-left text-xs">
                  <thead className="bg-surface-subtle text-muted">
                    <tr>
                      <th className="px-2.5 py-1.5 font-medium">Ngày ghi nhận</th>
                      <th className="px-2.5 py-1.5 text-right font-medium">Giá bán</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {[...history.data].reverse().map((pt) => (
                      <tr key={pt.id}>
                        <td className="tnum px-2.5 py-1 text-muted">{dateOnly(pt.recordedDate)}</td>
                        <td className="tnum px-2.5 py-1 text-right font-medium text-ink">
                          {money(pt.price)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
