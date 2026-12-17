/* Component React dùng Embedded SDK để tải dashboard vào trang web. 
Component cũng quản lý trạng thái đang tải, lỗi, đổi dashboard, làm mới và mở rộng khung hiển thị.*/ 

import { useCallback, useEffect, useRef, useState } from 'react';
import { embedDashboard, type EmbeddedDashboard } from '@superset-ui/embedded-sdk';
import { ExternalLink, Loader2, Maximize2, Minimize2, RefreshCw } from 'lucide-react';
import { Button, Card, CardBody, CardHeader, StatusPill } from '@/components/ui/primitives';
import {
  fetchSupersetGuestToken,
  type SupersetDashboardSlug,
  type SupersetGuestToken,
} from '@/mocks/api';

const DASHBOARD_OPTIONS: { slug: SupersetDashboardSlug; label: string }[] = [
  { slug: 'erp-profitability', label: '1. Lợi nhuận & Biên' },
  { slug: 'erp-competitors', label: '2. Đối thủ & Lịch sử giá' },
  { slug: 'erp-pricing-strategy', label: '3. Hiệu quả định giá' },
];

export interface SupersetEmbedProps {
  slug: SupersetDashboardSlug;
  title?: string;
  subtitle?: string;
  height?: number;
  allowSwitcher?: boolean;
  className?: string;
}

export function SupersetEmbed({
  slug,
  title = 'Apache Superset BI (Nhúng trực tiếp)',
  subtitle = 'Dữ liệu thực PostgreSQL Star Schema · tự động đồng bộ',
  height = 760,
  allowSwitcher = false,
  className,
}: SupersetEmbedProps) {
  const [activeSlug, setActiveSlug] = useState<SupersetDashboardSlug>(slug);
  const [expanded, setExpanded] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [meta, setMeta] = useState<SupersetGuestToken | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const latestMetaRef = useRef<SupersetGuestToken | null>(null);

  useEffect(() => {
    setActiveSlug(slug);
  }, [slug]);

  const handleReload = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    const mountPoint = containerRef.current;
    if (!mountPoint) return;

    let cancelled = false;
    let instance: EmbeddedDashboard | null = null;
    mountPoint.innerHTML = '';
    setLoading(true);
    setError(null);

    (async () => {
      try {
        const initial = await fetchSupersetGuestToken(activeSlug);
        if (cancelled) return;
        latestMetaRef.current = initial;
        setMeta(initial);

        instance = await embedDashboard({
          id: initial.embeddedId,
          supersetDomain: initial.supersetUrl,
          mountPoint,
          iframeTitle: initial.title,
          fetchGuestToken: async () => {
            // Always mint a fresh token on subsequent refreshes
            if (latestMetaRef.current?.token && reloadNonce >= 0) {
              const firstTok = latestMetaRef.current.token;
              latestMetaRef.current = { ...latestMetaRef.current, token: '' };
              if (firstTok) return firstTok;
            }
            const refreshed = await fetchSupersetGuestToken(activeSlug);
            return refreshed.token;
          },
          dashboardUiConfig: {
            hideTitle: true,
            hideChartControls: false,
            filters: {
              visible: true,
              expanded: false,
            },
          },
        });
        if (cancelled) {
          instance.unmount();
          return;
        }
        setLoading(false);
      } catch (err) {
        if (cancelled) return;
        setLoading(false);
        setError(
          err instanceof Error
            ? err.message
            : 'Không thể tải bảng điều khiển Apache Superset.',
        );
      }
    })();

    return () => {
      cancelled = true;
      if (instance) {
        try {
          instance.unmount();
        } catch {
          // ignore unmount errors on stale iframe
        }
      }
      mountPoint.innerHTML = '';
    };
  }, [activeSlug, reloadNonce]);

  const currentHeight = expanded ? Math.max(height + 200, 960) : height;
  const openDirectUrl = meta
    ? `${meta.supersetUrl}/superset/dashboard/${activeSlug}/`
    : `http://localhost:8088/superset/dashboard/${activeSlug}/`;

  return (
    <Card className={className}>
      <CardHeader
        title={title}
        subtitle={subtitle}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill tone={error ? 'danger' : loading ? 'info' : 'success'}>
              {error ? 'Chờ Superset' : loading ? 'Đang kết nối BI' : 'Superset Live'}
            </StatusPill>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setExpanded((prev) => !prev)}
              title={expanded ? 'Thu gọn chiều cao' : 'Mở rộng chiều cao'}
            >
              {expanded ? (
                <Minimize2 className="size-3.5" aria-hidden="true" />
              ) : (
                <Maximize2 className="size-3.5" aria-hidden="true" />
              )}
              {expanded ? 'Thu gọn' : 'Mở rộng'}
            </Button>
            <Button size="sm" variant="secondary" onClick={handleReload}>
              <RefreshCw className="size-3.5" aria-hidden="true" />
              Làm mới BI
            </Button>
            <a
              href={openDirectUrl}
              target="_blank"
              rel="noreferrer"
              title="Mở toàn màn hình trong tab mới nếu cần chỉnh sửa biểu đồ"
              className="inline-flex h-8 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface px-2.5 text-xs font-medium text-muted hover:bg-surface-subtle hover:text-ink"
            >
              <ExternalLink className="size-3.5" aria-hidden="true" />
            </a>
          </div>
        }
      />

      {allowSwitcher ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-border bg-surface-subtle px-5 py-2.5">
          <span className="text-xs font-medium text-muted">Bộ dashboard:</span>
          {DASHBOARD_OPTIONS.map((opt) => {
            const active = activeSlug === opt.slug;
            return (
              <button
                key={opt.slug}
                type="button"
                onClick={() => setActiveSlug(opt.slug)}
                className={
                  active
                    ? 'rounded-[var(--radius-control)] bg-primary px-3 py-1 text-xs font-medium text-white shadow-sm'
                    : 'rounded-[var(--radius-control)] border border-border bg-surface px-3 py-1 text-xs font-medium text-muted hover:text-ink'
                }
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      ) : null}

      <CardBody className="p-0">
        <div className="relative isolate w-full overflow-hidden rounded-b-[var(--radius-card)] bg-surface-subtle">
          {loading ? (
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-surface/90 text-xs text-muted">
              <Loader2 className="size-5 animate-spin text-primary" aria-hidden="true" />
              <span>Đang xác thực &amp; nhúng Apache Superset BI…</span>
            </div>
          ) : null}

          {error ? (
            <div
              className="flex flex-col items-center justify-center gap-3 p-8 text-center"
              style={{ minHeight: Math.min(currentHeight, 360) }}
            >
              <p className="max-w-md text-sm font-medium text-danger">{error}</p>
              <p className="max-w-md text-xs text-muted">
                Kiểm tra container Superset (`http://localhost:8088`) đã khởi động xong và thử tải
                lại.
              </p>
              <Button size="sm" variant="primary" onClick={handleReload}>
                <RefreshCw className="size-3.5" aria-hidden="true" />
                Thử lại
              </Button>
            </div>
          ) : null}

          <div
            ref={containerRef}
            style={{ height: `${currentHeight}px` }}
            className="w-full [&>iframe]:block [&>iframe]:h-full [&>iframe]:w-full [&>iframe]:border-0"
          />
        </div>
      </CardBody>
    </Card>
  );
}
