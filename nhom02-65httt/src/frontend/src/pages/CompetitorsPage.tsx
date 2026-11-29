import { ExternalLink, Star } from 'lucide-react';
import {
  Card,
  DemoBadge,
  ErrorState,
  LoadingState,
  PageHeader,
  StatusPill,
} from '@/components/ui/primitives';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { useAsync } from '@/hooks/useAsync';
import { listCompetitors } from '@/mocks/api';
import { quantity } from '@/lib/format';
import type { Competitor } from '@/types/domain';

export function CompetitorsPage() {
  const { data, loading, error, reload } = useAsync(() => listCompetitors(), []);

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
        {loading ? (
          <LoadingState />
        ) : error || !data ? (
          <ErrorState message={error ?? 'Không tải được đối thủ.'} onRetry={reload} />
        ) : (
          <DataTable
            columns={columns}
            rows={data}
            rowKey={(c) => c.id}
            caption="Danh sách đối thủ"
            emptyMessage="Chưa theo dõi đối thủ nào."
          />
        )}
      </Card>
    </>
  );
}
