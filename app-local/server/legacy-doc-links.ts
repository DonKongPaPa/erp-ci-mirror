import type { Knex } from 'knex';

/** R-068 只读档案的关联边读模型：只回关系、对端域、旧单号与新 id（可为空）。 */
export interface LegacyDocLinkView {
  readonly relation: string;
  readonly domain: string;
  readonly docNo: string;
  readonly id: string | null;
}

interface EdgeRow {
  readonly from_domain: string;
  readonly from_source_key: string;
  readonly to_domain: string;
  readonly to_source_key: string;
  readonly relation: string;
}

export async function legacyLinksOf(
  knex: Knex,
  domain: string,
  sourceKey: string | null | undefined,
): Promise<LegacyDocLinkView[]> {
  const key = sourceKey === null || sourceKey === undefined ? '' : String(sourceKey).trim();
  if (key === '') return [];
  const edges = await knex<EdgeRow>('legacy_doc_links')
    .select('from_domain', 'from_source_key', 'to_domain', 'to_source_key', 'relation')
    .where({ from_domain: domain, from_source_key: key })
    .orWhere({ to_domain: domain, to_source_key: key }) as EdgeRow[];
  const links: LegacyDocLinkView[] = [];
  for (const edge of edges) {
    const outgoing = edge.from_domain === domain && edge.from_source_key === key;
    const peerDomain = outgoing ? edge.to_domain : edge.from_domain;
    const peerKey = outgoing ? edge.to_source_key : edge.from_source_key;
    const mapping = await knex('legacy_code_mappings')
      .where({ domain: 'doc', legacy_key: `${peerDomain}:${peerKey}` })
      .first<{ new_id: string | null; new_code: string | null }>('new_id', 'new_code');
    links.push({
      relation: edge.relation,
      domain: peerDomain,
      docNo: mapping?.new_code ?? peerKey,
      id: mapping?.new_id ?? null,
    });
  }
  return links.sort((left, right) =>
    `${left.relation}\u0000${left.docNo}`.localeCompare(`${right.relation}\u0000${right.docNo}`));
}
