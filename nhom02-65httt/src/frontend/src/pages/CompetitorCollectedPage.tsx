import { useState } from 'react';
import { Database, ExternalLink, Search, TriangleAlert } from 'lucide-react';
import {
  CompetitorDetailModal,
  type CompetitorDetailItem,
} from '@/components/competitors/CompetitorDetailModal';
import {
  Card,
  KpiCard,
  ErrorState,
  Input,
  LoadingState,
  PageHeader,
  Select,
  StatusPill,
} from '@/components/ui/primitives';
import { DataTable, Pagination, type Column } from '@/components/ui/DataTable';
import { useAsync } from '@/hooks/useAsync';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import {
  getCompetitorStats,
  listCollectedCompetitorPrices,
} from '@/mocks/api';
import { dateTime, money, percent, quantity } from '@/lib/format';
import type { CollectedCompetitorPrice } from '@/mocks/collected';

function toDetailItem(r: CollectedCompetitorPrice): CompetitorDetailItem {
  return {
    id: r.id,
    title: r.productTitle,
    marketplaceCode: r.marketplaceCode,
    competitorName: r.sellerName,
    externalItemId: r.externalProductId,
    sourceUrl: r.url || null,
    sourceType: r.sourceType,
    sourceName: r.sourceName,
    listedPrice: r.listedPrice,
    effectivePrice: r.effectivePrice,
    soldCount: r.soldCount,
    rating: r.rating,
    shopRating: r.shopRating ?? null,
    confidence: r.confidence,
    skuCode: r.skuCode ?? null,
    matchStatus: r.matchStatus ?? null,
    verdict: r.verdict ?? null,
    isOutlier: r.isOutlier,
    fakeSaleWarning: Boolean(r.fakeSaleWarning),
    observedAt: r.observedAt,
  };
}

export function CompetitorCollectedPage() {
  const [term, setTerm] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [matchStatus, setMatchStatus] = useState('');
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<CompetitorDetailItem | null>(null);
  const q = useDebouncedValue(term);

  const { data, loading, error, reload } = useAsync(
    () =>
      Promise.all([
        listCollectedCompetitorPrices({
          q,
          categoryId: categoryId || undefined,
          matchStatus: matchStatus || undefined,
          page,
          pageSize: 12,
        }),
        getCompetitorStats(),
      ]).then(([paged, globalStats]) => ({ paged, globalStats })),
    [q, categoryId, matchStatus, page],
  );

  const pageData = data?.paged;
  const globalStats = data?.globalStats;
  const marketplaceCount = globalStats
    ? Object.keys(globalStats.marketplaceCounts).length
    : 4;

  const columns: Column<CollectedCompetitorPrice>[] = [
    {
      key: 'title',
      header: 'Sản phẩm (bấm xem chi tiết)',
      render: (r) => (
        <div className="min-w-0 max-w-xs xl:max-w-sm">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setDetail(toDetailItem(r))}
              className="truncate text-left font-medium text-ink hover:text-primary hover:underline"
              title={r.productTitle}
            >
              {r.productTitle}
            </button>
            {r.url && r.url.startsWith('https://') ? (
              <a
                href={r.url}
                target="_blank"
                rel="noreferrer"
                className="shrink-0 text-muted hover:text-primary"
                title="Mở trang sản phẩm trên sàn"
                aria-label="Mở trang sản phẩm trên sàn"
              >
                <ExternalLink className="size-3" aria-hidden="true" />
              </a>
            ) : null}
          </div>
          <p className="font-mono text-[11px] text-muted">
            {r.externalProductId} · {r.sourceName}
          </p>
        </div>
      ),
    },
    {
      key: 'seller',
      header: 'Shop / Nguồn',
      render: (r) => (
        <div className="text-xs">
          <span className="text-ink">{r.sellerName}</span>
          {r.shopRating != null ? (
            <span className="ml-1.5 font-medium text-warning" title="Đánh giá Shop">
              ★{r.shopRating}
            </span>
          ) : null}
        </div>
      ),
    },
    {
      key: 'category',
      header: 'Sàn',
      render: (r) => <StatusPill tone="neutral">{r.marketplaceCode}</StatusPill>,
    },
    {
      key: 'listed',
      header: 'Giá gốc',
      align: 'right',
      render: (r) => <span className="tnum text-muted">{money(r.listedPrice)}</span>,
    },
    {
      key: 'effective',
      header: 'Giá bán',
      align: 'right',
      sortable: true,
      sortValue: (r) => r.effectivePrice,
      render: (r) => (
        <span className={`tnum font-medium ${r.isOutlier ? 'text-danger' : 'text-ink'}`}>
          {money(r.effectivePrice)}
        </span>
      ),
    },
    {
      key: 'discount',
      header: 'Giảm',
      align: 'right',
      render: (r) => (
        <span className="tnum text-muted">
          {r.discountPercent == null ? '—' : percent(r.discountPercent / 100, 0)}
        </span>
      ),
    },
    {
      key: 'sold',
      header: 'Đã bán / ★',
      align: 'right',
      sortable: true,
      sortValue: (r) => r.soldCount ?? 0,
      render: (r) => (
        <div className="tnum text-xs">
          <span>{r.soldCount == null ? '—' : quantity(r.soldCount)}</span>
          {r.rating != null ? <span className="ml-1 text-muted">· ★{r.rating}</span> : null}
        </div>
      ),
    },
    {
      key: 'sku',
      header: 'SKU ERP',
      render: (r) =>
        r.skuCode ? (
          <div>
            <span
              className={`font-mono text-xs font-medium ${
                r.matchStatus === 'NEEDS_REVIEW' ? 'text-warning' : 'text-primary'
              }`}
            >
              {r.skuCode}
            </span>
            {r.matchStatus === 'NEEDS_REVIEW' ? (
              <p className="text-[10px] text-muted">(Chờ duyệt)</p>
            ) : null}
          </div>
        ) : (
          <span className="text-xs text-muted">
            {r.matchStatus === 'NEEDS_REVIEW' ? 'Chờ duyệt' : 'Chưa khớp'}
          </span>
        ),
    },
    {
      key: 'flag',
      header: 'Cờ',
      render: (r) =>
        r.isOutlier ? (
          <StatusPill tone="danger">Outlier</StatusPill>
        ) : r.fakeSaleWarning ? (
          <StatusPill tone="warning">Giảm ≥50%</StatusPill>
        ) : r.isPromotional ? (
          <StatusPill tone="info">Khuyến mãi</StatusPill>
        ) : (
          <span className="text-xs text-muted">—</span>
        ),
    },
  ];

  return (
    <>
      <PageHeader
        title="Dữ liệu đối thủ thu thập"
        description="Dữ liệu thị trường thực tế đa sàn (Shopee, Tiki, Lazada, MemoryZone & Chrome Extension). Bấm vào tên sản phẩm để xem đầy đủ thông số & lịch sử giá."
        actions={
          <>
            <StatusPill tone="neutral">LIVE POSTGRES</StatusPill>
            <StatusPill tone="success">
              <Database className="size-3" aria-hidden="true" />
              ĐA SÀN · {quantity(globalStats?.total ?? 0)} bản ghi
            </StatusPill>
          </>
        }
      />

      <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="Tổng bản ghi toàn hệ thống"
          value={quantity(globalStats?.total ?? 0)}
          hint={
            globalStats?.latestObservedAt
              ? `Cập nhật ${dateTime(globalStats.latestObservedAt)}`
              : 'PostgreSQL / Crawler API'
          }
        />
        <KpiCard
          label="Đã khớp SKU & Sàn phủ"
          value={quantity(globalStats?.matchedCount ?? 0)}
          tone="success"
          hint={`${marketplaceCount} sàn · ${quantity(globalStats?.needsReviewCount ?? 0)} chờ duyệt`}
        />
        <KpiCard
          label="Outlier & Sale ảo (toàn DB)"
          value={`${quantity(globalStats?.outlierCount ?? 0)} / ${quantity(globalStats?.fakeSaleCount ?? 0)}`}
          tone="warning"
          hint="Outlier bị loại / Giảm ≥50% toàn hệ thống"
          icon={<TriangleAlert className="size-4" />}
        />
        <KpiCard
          label="Nguồn"
          value="Đa sàn + Extension"
          hint="Shopee · Website · Tiki · Lazada · Clipper"
        />
      </div>

      <Card>
        <div className="flex flex-col gap-3 border-b border-border p-4 lg:flex-row lg:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden="true" />
            <Input
              value={term}
              onChange={(e) => {
                setTerm(e.target.value);
                setPage(1);
              }}
              placeholder="Tìm tên sản phẩm, SKU ERP, shop, product id…"
              aria-label="Tìm dữ liệu thu thập"
              className="pl-8"
            />
          </div>
          <Select
            value={categoryId}
            onChange={(e) => {
              setCategoryId(e.target.value);
              setPage(1);
            }}
            aria-label="Lọc theo sàn"
            className="lg:w-48"
          >
            <option value="">Tất cả sàn</option>
            <option value="SHOPEE">Shopee</option>
            <option value="TIKI">Tiki</option>
            <option value="LAZADA">Lazada</option>
            <option value="TIKTOK_SHOP">TikTok Shop</option>
            <option value="WEBSITE">Website (MemoryZone)</option>
          </Select>
          <Select
            value={matchStatus}
            onChange={(e) => {
              setMatchStatus(e.target.value);
              setPage(1);
            }}
            aria-label="Lọc theo trạng thái khớp SKU"
            className="lg:w-48"
          >
            <option value="">Mọi trạng thái khớp</option>
            <option value="AUTO_MATCHED">Khớp tự động</option>
            <option value="MANUALLY_MATCHED">Đã duyệt tay</option>
            <option value="NEEDS_REVIEW">Chờ duyệt SKU</option>
            <option value="REJECTED">Chưa khớp SKU</option>
          </Select>
        </div>

        {loading && !pageData ? (
          <LoadingState />
        ) : error || !pageData ? (
          <ErrorState message={error ?? 'Không tải được dữ liệu thu thập.'} onRetry={reload} />
        ) : (
          <>
            <DataTable
              columns={columns}
              rows={pageData.data}
              rowKey={(r) => r.id}
              caption="Dữ liệu đối thủ thu thập"
              emptyMessage="Không có bản ghi phù hợp."
              compact
            />
            <Pagination
              page={pageData.meta.page}
              totalPages={pageData.meta.totalPages}
              total={pageData.meta.total}
              onPage={setPage}
            />
          </>
        )}
        {loading && data ? (
          <p className="px-4 pb-2 text-xs text-muted" role="status">
            Đang tải…
          </p>
        ) : null}
      </Card>

      <CompetitorDetailModal item={detail} onClose={() => setDetail(null)} onUpdated={reload} />
    </>
  );
}
