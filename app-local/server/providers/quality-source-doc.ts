import type { Application } from '@nocobase/app-server/application';
import { databaseManagerToken, type DatabaseManager } from '@nocobase/db';
import {
  createServiceToken,
  ServiceProvider,
  type ServiceToken,
} from '@nocobase/service-provider';
import type { Knex } from 'knex';

import { dateOnly, shanghaiDate } from '../helpers/date-only.js';

/**
 * R-003：质量工单只读来源单据的三个窄查询。
 *
 * 按单号精确查，只回设计的业务字段 —— 金额、经办人、联系人、电话、地址、备注与
 * 内部编号都不出现在返回对象里（内部标识只用于连接与去重）。查不到返回 undefined。
 */
export type QualitySourceDocType =
  'sales_order' | 'receivable_recon' | 'sales_return';

export interface QualitySourceOrderLine {
  readonly itemCode: string;
  readonly itemName: string;
  readonly qty: number;
  readonly shippedQty: number;
  readonly returnedQty: number;
}

export interface QualitySourceOrderSummary {
  readonly type: 'sales_order';
  readonly docNo: string;
  readonly orderDate: string;
  readonly status: string;
  readonly customerName: string | null;
  readonly lines: readonly QualitySourceOrderLine[];
}

export interface QualitySourceReconSummary {
  readonly type: 'receivable_recon';
  readonly docNo: string;
  readonly reconDate: string;
  readonly status: string;
  readonly customerName: string | null;
  readonly outDocNos: readonly string[];
  readonly returnDocNos: readonly string[];
}

export interface QualitySourceReturnLine {
  readonly itemCode: string;
  readonly itemName: string;
  readonly returnQty: number;
}

export interface QualitySourceReturnSummary {
  readonly type: 'sales_return';
  readonly docNo: string;
  readonly returnDate: string;
  readonly status: string;
  readonly customerName: string | null;
  readonly lines: readonly QualitySourceReturnLine[];
}

export type QualitySourceDocSummary =
  | QualitySourceOrderSummary
  | QualitySourceReconSummary
  | QualitySourceReturnSummary;

export interface QualitySourceDocReader {
  find(
    type: QualitySourceDocType,
    docNo: string,
  ): Promise<QualitySourceDocSummary | undefined>;
}

const num = (value: unknown): number => Number(value ?? 0);
const text = (value: string | null | undefined): string => value ?? '';

/** 客户名称只在实体表上；只取 id 与名称，不读联系方式。 */
async function customerNamesOf(
  knex: Knex,
  ids: readonly (string | null | undefined)[],
): Promise<Map<string, string>> {
  const unique = [
    ...new Set(
      ids.filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ];
  if (unique.length === 0) return new Map();
  const rows = (await knex('customers as c')
    .join('business_entities as e', 'e.id', 'c.entity_id')
    .select('c.id as id', 'e.name as name')
    .whereIn('c.id', unique)) as readonly { id: string; name: string | null }[];
  return new Map(rows.map((row) => [row.id, row.name ?? ''] as const));
}

interface SalesOrderRow {
  id: string;
  order_no: string;
  order_date: string | Date;
  status: string;
  customer_id: string | null;
}
interface SalesOrderLineRow {
  item_code: string | null;
  item_name: string | null;
  qty: string | number;
  shipped_qty: string | number;
  returned_qty: string | number;
}
interface ReconRow {
  id: string;
  doc_no: string;
  recon_date: string | Date;
  status: string;
  customer_id: string | null;
}
interface SnapshotRow {
  side: string;
  source_doc_id: string;
}
interface ReturnDocRow {
  id: string;
  doc_no: string;
  partner_id: string | null;
  status: string;
  posted_at: string | Date | null;
  created_at: string | Date;
}
interface ReturnLineRow {
  item_code: string | null;
  item_name: string | null;
  return_qty: string | number;
}

export class DatabaseQualitySourceDocReader implements QualitySourceDocReader {
  public constructor(private readonly database: DatabaseManager) {}

  private async knex(): Promise<Knex> {
    return await this.database.connection().client<Knex>();
  }

  public async find(
    type: QualitySourceDocType,
    docNo: string,
  ): Promise<QualitySourceDocSummary | undefined> {
    if (type === 'sales_order') return await this.salesOrder(docNo);
    if (type === 'receivable_recon') return await this.receivableRecon(docNo);
    return await this.salesReturn(docNo);
  }

  private async salesOrder(
    docNo: string,
  ): Promise<QualitySourceOrderSummary | undefined> {
    const knex = await this.knex();
    const row = await knex<SalesOrderRow>('sales_orders')
      .select('id', 'order_no', 'order_date', 'status', 'customer_id')
      .where('order_no', '=', docNo)
      .first();
    if (row === undefined) return undefined;
    const lines = (await knex<SalesOrderLineRow>('sales_order_lines as l')
      .leftJoin('items as i', 'i.id', 'l.item_id')
      .select(
        'i.code as item_code',
        'i.name as item_name',
        'l.qty as qty',
        'l.shipped_qty as shipped_qty',
        'l.returned_qty as returned_qty',
      )
      .where('l.order_id', '=', row.id)
      .orderBy('l.id', 'asc')) as readonly SalesOrderLineRow[];
    const names = await customerNamesOf(knex, [row.customer_id]);
    return {
      type: 'sales_order',
      docNo: String(row.order_no),
      orderDate: dateOnly(row.order_date),
      status: String(row.status),
      customerName:
        row.customer_id === null ? null : (names.get(row.customer_id) ?? null),
      lines: lines.map((line) => ({
        itemCode: text(line.item_code),
        itemName: text(line.item_name),
        qty: num(line.qty),
        shippedQty: num(line.shipped_qty),
        returnedQty: num(line.returned_qty),
      })),
    };
  }

  private async receivableRecon(
    docNo: string,
  ): Promise<QualitySourceReconSummary | undefined> {
    const knex = await this.knex();
    const row = await knex<ReconRow>('receivable_recons')
      .select('id', 'doc_no', 'recon_date', 'status', 'customer_id')
      .where('doc_no', '=', docNo)
      .first();
    if (row === undefined) return undefined;
    const snapshots = (await knex<SnapshotRow>('recon_snapshot_lines')
      .select('side', 'source_doc_id')
      .where('recon_id', '=', row.id)) as readonly SnapshotRow[];
    const sourceIds = [
      ...new Set(snapshots.map((line) => String(line.source_doc_id))),
    ];
    const docs =
      sourceIds.length === 0
        ? []
        : ((await knex<{ id: string; doc_no: string }>('stock_docs')
            .select('id', 'doc_no')
            .whereIn('id', sourceIds)) as readonly {
            id: string;
            doc_no: string;
          }[]);
    const docNoById = new Map(
      docs.map((doc) => [doc.id, String(doc.doc_no)] as const),
    );
    const outDocNos = new Set<string>();
    const returnDocNos = new Set<string>();
    for (const line of snapshots) {
      const number = docNoById.get(String(line.source_doc_id));
      if (number === undefined) continue;
      if (line.side === 'out') outDocNos.add(number);
      else if (line.side === 'return') returnDocNos.add(number);
    }
    const names = await customerNamesOf(knex, [row.customer_id]);
    return {
      type: 'receivable_recon',
      docNo: String(row.doc_no),
      reconDate: dateOnly(row.recon_date),
      status: String(row.status),
      customerName:
        row.customer_id === null ? null : (names.get(row.customer_id) ?? null),
      outDocNos: [...outDocNos].sort(),
      returnDocNos: [...returnDocNos].sort(),
    };
  }

  private async salesReturn(
    docNo: string,
  ): Promise<QualitySourceReturnSummary | undefined> {
    const knex = await this.knex();
    const row = await knex<ReturnDocRow>('return_docs')
      .select('id', 'doc_no', 'partner_id', 'status', 'posted_at', 'created_at')
      .where('doc_no', '=', docNo)
      .where('doc_type', '=', 'sales')
      .first();
    if (row === undefined) return undefined;
    const lines = (await knex<ReturnLineRow>('return_doc_lines as l')
      .leftJoin('items as i', 'i.id', 'l.item_id')
      .select(
        'i.code as item_code',
        'i.name as item_name',
        'l.return_qty as return_qty',
      )
      .where('l.doc_id', '=', row.id)
      .orderBy('l.id', 'asc')) as readonly ReturnLineRow[];
    const names = await customerNamesOf(knex, [row.partner_id]);
    return {
      type: 'sales_return',
      docNo: String(row.doc_no),
      returnDate: shanghaiDate(row.posted_at ?? row.created_at),
      status: String(row.status),
      customerName:
        row.partner_id === null ? null : (names.get(row.partner_id) ?? null),
      lines: lines.map((line) => ({
        itemCode: text(line.item_code),
        itemName: text(line.item_name),
        returnQty: num(line.return_qty),
      })),
    };
  }
}

export const qualitySourceDocReaderToken: ServiceToken<QualitySourceDocReader> =
  createServiceToken<QualitySourceDocReader>('app/quality-source-doc-reader');

export default class QualitySourceDocProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.quality-source-doc';

  public override register(): void {
    this.app.container.singleton(qualitySourceDocReaderToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      return new DatabaseQualitySourceDocReader(database);
    });
  }
}
