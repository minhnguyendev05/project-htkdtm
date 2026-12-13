import { useState } from 'react';
import { ExternalLink, Search, Star } from 'lucide-react';
import {
  Card,
  DemoBadge,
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
import { listCompetitors } from '@/mocks/api';
import { quantity } from '@/lib/format';
import type { Competitor } from '@/types/domain';

export function CompetitorsPage() {
  const [term, setTerm] = useState('');
  const [marketplace, setMarketplace] = useState('');
  const [statusFilter, setStatusFilter] = useState<'' | 'TRACKING' | 'PAUSED'>('');
  const [page, setPage] = useState(1);
  const q = useDebouncedValue(term);

  const { data, loading, error, reload } = useAsync(
    () =>
      listCompetitors({
        q,
        marketplace: marketplace || undefined,
        status: statusFilter || undefined,
        page,
        pageSize: 15,
      }),
    [q, marketplace, statusFilter, page],
  );

  const columns: Column<Competitor>[] = [
    {
      key: 'name',
      header: 'Đối thủ / Nguồn',
      sortable: true,
      sortValue: (c) => c.name,
      render: (c) => (
        <div className="flex items-center gap-1.5">
          <span className="font-medium text-ink">{c.name}</span>
          {c.shopRating != null ? (
            <span
              className="inline-flex items-center gap-0.5 text-xs font-medium text-warning"
              title="Đánh giá Shop"
            >
              <Star className="size-3 fill-current" aria-hidden="true" />
              {c.shopRating}
            </span>
          ) : null}
        </div>
      ),
    },
    { key: 'marketplace', header: 'Sàn', render: (c) => <StatusPill tone="neutral">{c.marketplaceCode}</StatusPill> },
    {
      key: 'shopRating',
      header: 'Đánh giá shop',
      align: 'right',
      sortable: true,
      sortValue: (c) => c.shopRating ?? 0,
      render: (c) =>
        c.shopRating != null ? (
          <span className="tnum inline-flex items-center gap-0.5 text-xs font-medium text-warning">
            <Star className="size-3 fill-current" aria-hidden="true" />
            {c.shopRating}
          </span>
        ) : (
          <span className="text-xs text-muted">—</span>
        ),
    },
    {
      key: 'listingCount',
      header: 'Số sản phẩm',
      align: 'right',
      sortable: true,
      sortValue: (c) => c.listingCount ?? 0,
      render: (c) => <span className="tnum font-medium">{quantity(c.listingCount ?? 0)}</span>,
    },
    {
      key: 'url',
      header: 'Gian hàng / Mẫu',
      render: (c) => (
        <a
          href={c.storeUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
        >
          Mở <ExternalLink className="size-3" aria-hidden="true" />
        </a>
      ),
    },
    {
      key: 'status',
      header: 'Trạng thái khớp SKU',
      render: (c) =>
        c.status === 'TRACKING' ? (
          <StatusPill tone="success">Đang theo dõi</StatusPill>
        ) : (
          <StatusPill tone="neutral">Chưa khớp SKU</StatusPill>
        ),
    },
  ];

  return (
    <>
      <PageHeader
        title="Đối thủ"
        description="Danh sách shop/nguồn đối thủ tổng hợp từ dữ liệu đã thu thập; shop có sản phẩm khớp hoặc chờ duyệt SKU hiển thị 'Đang theo dõi'."
        actions={<DemoBadge />}
      />
      <Card>
        <div className="flex flex-col gap-3 border-b border-border p-4 lg:flex-row lg:items-center">
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted"
              aria-hidden="true"
            />
            <Input
              value={term}
              onChange={(e) => {
                setTerm(e.target.value);
                setPage(1);
              }}
              placeholder="Tìm tên shop / nhà bán lẻ…"
              aria-label="Tìm đối thủ"
              className="pl-8"
            />
          </div>
          <Select
            value={marketplace}
            onChange={(e) => {
              setMarketplace(e.target.value);
              setPage(1);
            }}
            aria-label="Lọc theo sàn"
            className="lg:w-44"
          >
            <option value="">Tất cả sàn</option>
            <option value="SHOPEE">Shopee</option>
            <option value="WEBSITE">Website bán lẻ</option>
            <option value="TIKI">Tiki</option>
            <option value="LAZADA">Lazada</option>
          </Select>
          <Select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as '' | 'TRACKING' | 'PAUSED');
              setPage(1);
            }}
            aria-label="Lọc theo trạng thái khớp"
            className="lg:w-48"
          >
            <option value="">Mọi trạng thái</option>
            <option value="TRACKING">Đang theo dõi (có khớp SKU)</option>
            <option value="PAUSED">Chưa khớp SKU</option>
          </Select>
        </div>

        {loading && !data ? (
          <LoadingState />
        ) : error || !data ? (
          <ErrorState message={error ?? 'Không tải được đối thủ.'} onRetry={reload} />
        ) : (
          <>
            <DataTable
              columns={columns}
              rows={data.data}
              rowKey={(c) => c.id}
              caption="Danh sách đối thủ"
              emptyMessage="Chưa theo dõi đối thủ nào."
            />
            <Pagination
              page={data.meta.page}
              totalPages={data.meta.totalPages}
              total={data.meta.total}
              onPage={setPage}
            />
          </>
        )}
      </Card>
    </>
  );
}
