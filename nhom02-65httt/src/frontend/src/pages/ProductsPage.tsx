import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Download, Plus, Search } from 'lucide-react';
import { useAuth } from '@/auth/AuthContext';
import {
  Button,
  Card,
  DemoBadge,
  ErrorState,
  Field,
  Input,
  LoadingState,
  PageHeader,
  Select,
  StatusPill,
} from '@/components/ui/primitives';
import { Modal } from '@/components/ui/Modal';
import { DataTable, Pagination, type Column } from '@/components/ui/DataTable';
import { useAsync } from '@/hooks/useAsync';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { createProduct, listCategories, listProducts, listSuppliers } from '@/mocks/api';
import { downloadCsv } from '@/lib/csv';
import { dateTime, money, quantity } from '@/lib/format';
import type { Product } from '@/types/domain';

export function ProductsPage() {
  const { has } = useAuth();
  const canWrite = has('product.write');
  const [searchParams] = useSearchParams();
  const urlQuery = searchParams.get('q') ?? '';
  const [term, setTerm] = useState(urlQuery);
  const [categoryId, setCategoryId] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const q = useDebouncedValue(term);

  const [createOpen, setCreateOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formErr, setFormErr] = useState<string | null>(null);
  const [skuCode, setSkuCode] = useState('');
  const [prodName, setProdName] = useState('');
  const [brand, setBrand] = useState('');
  const [modelCode, setModelCode] = useState('');
  const [newCatId, setNewCatId] = useState('');
  const [newSupId, setNewSupId] = useState('');
  const [price, setPrice] = useState('500000');
  const [purchaseCost, setPurchaseCost] = useState('320000');
  const [inboundCost, setInboundCost] = useState('5000');
  const [packagingCost, setPackagingCost] = useState('3000');
  const [onHandQty, setOnHandQty] = useState('50');

  useEffect(() => {
    setTerm(urlQuery);
    setPage(1);
  }, [urlQuery]);

  const { data, loading, error, reload } = useAsync(
    () =>
      Promise.all([
        listProducts({
          q,
          categoryId: categoryId || undefined,
          supplierId: supplierId || undefined,
          status: status || undefined,
          page,
          pageSize: 10,
        }),
        listSuppliers(),
        listCategories(),
      ]).then(([products, suppliers, categories]) => ({ products, suppliers, categories })),
    [q, categoryId, supplierId, status, page],
  );

  const columns: Column<Product>[] = [
    {
      key: 'sku',
      header: 'SKU',
      sortable: true,
      sortValue: (p) => p.skuCode,
      render: (p) => (
        <Link
          to={`/products/${p.id}`}
          className="font-mono text-xs font-medium text-primary hover:underline"
        >
          {p.skuCode}
        </Link>
      ),
    },
    {
      key: 'name',
      header: 'Sản phẩm',
      sortable: true,
      sortValue: (p) => p.name,
      render: (p) => (
        <div className="min-w-0">
          <p className="truncate font-medium text-ink">{p.name}</p>
          {p.variantName ? <p className="text-xs text-muted">{p.variantName}</p> : null}
        </div>
      ),
    },
    { key: 'category', header: 'Danh mục', render: (p) => <span className="text-muted">{p.categoryName}</span> },
    {
      key: 'supplier',
      header: 'Nhà cung cấp',
      render: (p) => <span className="text-muted">{p.supplierName ?? '—'}</span>,
    },
    {
      key: 'cost',
      header: 'Giá vốn',
      align: 'right',
      sortable: true,
      sortValue: (p) => p.unitCost,
      render: (p) => <span className="tnum">{money(p.unitCost)}</span>,
    },
    {
      key: 'price',
      header: 'Giá bán',
      align: 'right',
      sortable: true,
      sortValue: (p) => p.currentPrice,
      render: (p) => <span className="tnum">{money(p.currentPrice)}</span>,
    },
    {
      key: 'available',
      header: 'Tồn khả dụng',
      align: 'right',
      sortable: true,
      sortValue: (p) => p.availableQty ?? -1,
      render: (p) => <span className="tnum">{quantity(p.availableQty)}</span>,
    },
    {
      key: 'status',
      header: 'Trạng thái',
      render: (p) =>
        p.status === 'ACTIVE' ? (
          <StatusPill tone="success">Đang bán</StatusPill>
        ) : (
          <StatusPill tone="neutral">Lưu trữ</StatusPill>
        ),
    },
    {
      key: 'updated',
      header: 'Cập nhật',
      align: 'right',
      render: (p) => <span className="tnum text-muted">{dateTime(p.updatedAt)}</span>,
    },
  ];

  function exportCsv() {
    const rows = (data?.products.data ?? []).map((p) => [
      p.skuCode,
      p.name,
      p.categoryName,
      p.supplierName ?? '',
      p.unitCost,
      p.currentPrice,
      p.availableQty,
      p.status,
    ]);
    downloadCsv(
      'san-pham.csv',
      ['SKU', 'Sản phẩm', 'Danh mục', 'Nhà cung cấp', 'Giá vốn', 'Giá bán', 'Tồn khả dụng', 'Trạng thái'],
      rows,
    );
  }

  function openCreate() {
    setFormErr(null);
    setSkuCode('');
    setProdName('');
    setBrand('');
    setModelCode('');
    setNewCatId(data?.categories[0]?.id ?? '');
    setNewSupId(data?.suppliers[0]?.id ?? '');
    setPrice('500000');
    setPurchaseCost('320000');
    setInboundCost('5000');
    setPackagingCost('3000');
    setOnHandQty('50');
    setCreateOpen(true);
  }

  async function onCreateSubmit() {
    if (!skuCode.trim() || !prodName.trim() || !newCatId) {
      setFormErr('Vui lòng nhập mã SKU, tên sản phẩm và danh mục.');
      return;
    }
    setSaving(true);
    setFormErr(null);
    try {
      await createProduct({
        skuCode: skuCode.trim().toUpperCase(),
        name: prodName.trim(),
        brand: brand.trim() || null,
        modelCode: modelCode.trim() || null,
        categoryId: newCatId,
        primarySupplierId: newSupId || null,
        currentPrice: Number(price),
        purchaseCost: Number(purchaseCost) || 0,
        inboundCost: Number(inboundCost) || 0,
        packagingCost: Number(packagingCost) || 0,
        onHandQty: Number(onHandQty) || 0,
      });
      setCreateOpen(false);
      reload();
    } catch (err) {
      setFormErr(err instanceof Error ? err.message : 'Không tạo được sản phẩm.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Sản phẩm / SKU"
        description="Danh mục sản phẩm, giá vốn và giá bán hiện tại. Không xoá cứng sản phẩm đã phát sinh lịch sử."
        actions={
          <>
            <DemoBadge />
            <Button
              variant="secondary"
              size="sm"
              onClick={exportCsv}
              disabled={!data || data.products.data.length === 0}
            >
              <Download className="size-4" aria-hidden="true" />
              Xuất CSV
            </Button>
            {canWrite ? (
              <Button variant="primary" size="sm" onClick={openCreate} disabled={!data}>
                <Plus className="size-4" aria-hidden="true" />
                Tạo sản phẩm
              </Button>
            ) : null}
          </>
        }
      />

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
              placeholder="Tìm theo mã SKU hoặc tên sản phẩm…"
              aria-label="Tìm sản phẩm"
              className="pl-8"
            />
          </div>
          <Select
            value={categoryId}
            onChange={(e) => {
              setCategoryId(e.target.value);
              setPage(1);
            }}
            aria-label="Lọc theo danh mục"
            className="lg:w-44"
          >
            <option value="">Tất cả danh mục</option>
            {(data?.categories ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
          <Select
            value={supplierId}
            onChange={(e) => {
              setSupplierId(e.target.value);
              setPage(1);
            }}
            aria-label="Lọc theo nhà cung cấp"
            className="lg:w-52"
          >
            <option value="">Tất cả nhà cung cấp</option>
            {(data?.suppliers ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
          <Select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
            aria-label="Lọc theo trạng thái"
            className="lg:w-40"
          >
            <option value="">Mọi trạng thái</option>
            <option value="ACTIVE">Đang bán</option>
            <option value="ARCHIVED">Lưu trữ</option>
          </Select>
        </div>

        {loading && !data ? (
          <LoadingState />
        ) : error || !data ? (
          <ErrorState message={error ?? 'Không tải được sản phẩm.'} onRetry={reload} />
        ) : (
          <>
            <DataTable
              columns={columns}
              rows={data.products.data}
              rowKey={(p) => p.id}
              caption="Danh sách sản phẩm"
              emptyMessage="Không có sản phẩm phù hợp bộ lọc."
            />
            <Pagination
              page={data.products.meta.page}
              totalPages={data.products.meta.totalPages}
              total={data.products.meta.total}
              onPage={setPage}
            />
          </>
        )}
        {loading && data ? (
          <p className="px-4 pb-2 text-xs text-muted" role="status">
            Đang cập nhật…
          </p>
        ) : null}
      </Card>

      <p className="mt-3 text-xs text-muted">
        Tổng {data ? quantity(data.products.meta.total) : '—'} SKU · giá vốn và giá bán hiển thị
        theo VND.
      </p>

      <Modal
        open={createOpen}
        title="Tạo sản phẩm (SKU mới)"
        description="Khởi tạo SKU chuẩn kèm cấu trúc giá vốn và tồn kho ban đầu."
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setCreateOpen(false)}>
              Huỷ
            </Button>
            <Button variant="primary" size="sm" onClick={onCreateSubmit} disabled={saving}>
              {saving ? 'Đang tạo…' : 'Lưu sản phẩm'}
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Mã SKU *" htmlFor="new-sku">
            <Input id="new-sku" value={skuCode} onChange={(e) => setSkuCode(e.target.value)} placeholder="VD: LOGI-G304-BLK" />
          </Field>
          <Field label="Thương hiệu" htmlFor="new-brand">
            <Input id="new-brand" value={brand} onChange={(e) => setBrand(e.target.value)} placeholder="Logitech" />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Tên sản phẩm *" htmlFor="new-name">
              <Input id="new-name" value={prodName} onChange={(e) => setProdName(e.target.value)} placeholder="Chuột không dây Logitech G304" />
            </Field>
          </div>
          <Field label="Danh mục *" htmlFor="new-cat">
            <Select id="new-cat" value={newCatId} onChange={(e) => setNewCatId(e.target.value)}>
              {(data?.categories ?? []).map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Nhà cung cấp chính" htmlFor="new-sup">
            <Select id="new-sup" value={newSupId} onChange={(e) => setNewSupId(e.target.value)}>
              <option value="">— Chưa gắn —</option>
              {(data?.suppliers ?? []).map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Mã model (hỗ trợ khớp crawler)" htmlFor="new-model">
            <Input id="new-model" value={modelCode} onChange={(e) => setModelCode(e.target.value)} placeholder="G304" />
          </Field>
          <Field label="Giá bán hiện tại (₫) *" htmlFor="new-price">
            <Input id="new-price" type="number" min={1000} value={price} onChange={(e) => setPrice(e.target.value)} />
          </Field>
          <Field label="Giá nhập (₫)" htmlFor="new-cost">
            <Input id="new-cost" type="number" min={0} value={purchaseCost} onChange={(e) => setPurchaseCost(e.target.value)} />
          </Field>
          <Field label="Vận chuyển đầu vào (₫)" htmlFor="new-inb">
            <Input id="new-inb" type="number" min={0} value={inboundCost} onChange={(e) => setInboundCost(e.target.value)} />
          </Field>
          <Field label="Đóng gói (₫)" htmlFor="new-pkg">
            <Input id="new-pkg" type="number" min={0} value={packagingCost} onChange={(e) => setPackagingCost(e.target.value)} />
          </Field>
          <Field label="Tồn kho đầu kỳ" htmlFor="new-stock">
            <Input id="new-stock" type="number" min={0} value={onHandQty} onChange={(e) => setOnHandQty(e.target.value)} />
          </Field>
          {formErr ? (
            <p className="sm:col-span-2 text-xs text-danger" role="alert">{formErr}</p>
          ) : null}
        </div>
      </Modal>
    </>
  );
}
