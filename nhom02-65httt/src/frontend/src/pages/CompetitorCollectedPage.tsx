import { useState } from 'react';
import { Database, ExternalLink, Search, TriangleAlert } from 'lucide-react';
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
  collectedMeta,
  collectedStats,
  listCollectedCompetitorPrices,
} from '@/mocks/api';
import { dateTime, money, percent, quantity } from '@/lib/format';
import type { CollectedCompetitorPrice } from '@/mocks/collected';

export function CompetitorCollectedPage() {
  const [term, setTerm] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [page, setPage] = useState(1);
  const q = useDebouncedValue(term);

  const { data, loading, error, reload } = useAsync(
    () => listCollectedCompetitorPrices({ q, categoryId: categoryId || undefined, page, pageSize: 12 }),
    [q, categoryId, page],
  );

  const meta = collectedMeta();
  const stats = collectedStats();
  const outlierCount = stats.outlierCount;

  const columns: Column<CollectedCompetitorPrice>[] = [
    {
      key: 'title',
      header: 'Sản phẩm',
      render: (r) => (
        <div className="min-w-0 max-w-md">
          {r.url && r.url.startsWith('https://') ? (
            <a
              href={r.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex max-w-md items-center gap-1 truncate font-medium text-ink hover:text-primary hover:underline"
              title={r.productTitle}
            >
              <span className="truncate">{r.productTitle}</span>
              <ExternalLink className="size-3 shrink-0" aria-hidden="true" />
            </a>
          ) : (
            <p className="truncate font-medium text-ink" title={r.productTitle}>
              {r.productTitle}
            </p>
          )}
          <p className="font-mono text-[11px] text-muted">
            {r.externalProductId} · {r.sourceName}
          </p>
        </div>
      ),
    },
    { key: 'seller', header: 'Shop / Nguồn', render: (r) => <span className="text-muted">{r.sellerName}</span> },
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
        description="Dữ liệu thị trường thực tế từ nhiều sàn (Shopee, Tiki, Lazada, MemoryZone & Chrome Extension) lưu trong PostgreSQL."
        actions={
          <>
            <StatusPill tone="neutral">LIVE POSTGRES</StatusPill>
            <StatusPill tone="success">
              <Database className="size-3" aria-hidden="true" />
              {meta.marketplaceCode} · {quantity(meta.total)} bản ghi
            </StatusPill>
          </>
        }
      />

      <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Tổng bản ghi" value={quantity(data?.meta.total ?? meta.total)} hint={`Cập nhật ${dateTime(meta.collectedAt)}`} />
        <KpiCard label="Số sàn (trang này)" value={quantity(stats.categoryCount)} hint="Shopee · Tiki · Lazada · Web" />
        <KpiCard
          label="Outlier (trang này)"
          value={quantity(outlierCount)}
          tone="warning"
          hint="Giá lệch bất thường bị loại khỏi trung vị"
          icon={<TriangleAlert className="size-4" />}
        />
        <KpiCard label="Nguồn" value="Đa sàn + Extension" hint="Tiki · LichSuGia · MemoryZone · Clipper" />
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
            className="lg:w-56"
          >
            <option value="">Tất cả sàn</option>
            <option value="SHOPEE">Shopee</option>
            <option value="TIKI">Tiki</option>
            <option value="LAZADA">Lazada</option>
            <option value="TIKTOK_SHOP">TikTok Shop</option>
            <option value="WEBSITE">Website (MemoryZone)</option>
          </Select>
        </div>

        {loading && !data ? (
          <LoadingState />
        ) : error || !data ? (
          <ErrorState message={error ?? 'Không tải được dữ liệu thu thập.'} onRetry={reload} />
        ) : (
          <>
            <DataTable
              columns={columns}
              rows={data.data}
              rowKey={(r) => r.id}
              caption="Dữ liệu đối thủ thu thập"
              emptyMessage="Không có bản ghi phù hợp."
            />
            <Pagination
              page={data.meta.page}
              totalPages={data.meta.totalPages}
              total={data.meta.total}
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
    </>
  );
}
