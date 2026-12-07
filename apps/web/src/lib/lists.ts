// Lists that come page by page (`cursorQueryOptions`): an action's response is written into their cache, so that the
// view is correct without reloading.
interface Identified {
  id: string;
}

interface FetchedPage<TItem> {
  items: TItem[];
  nextCursor?: string | null;
}

// Fetches a list that comes page by page up to the end: for the little that the UI needs as a whole. If the first page
// is already there (startup), it continues after it.
export async function collectPages<TItem>(
  fetchPage: (cursor: string | null) => Promise<FetchedPage<TItem>>,
  firstPage?: FetchedPage<TItem>,
): Promise<TItem[]> {
  const items: TItem[] = [];
  let page: FetchedPage<TItem> = firstPage ?? (await fetchPage(null));
  items.push(...page.items);
  while (page.nextCursor != null) {
    page = await fetchPage(page.nextCursor);
    items.push(...page.items);
  }
  return items;
}

interface PagedList<TPage, TParam> {
  pages: TPage[];
  pageParams: TParam[];
}

function mapItems<TItem, TPage extends { items: TItem[] }, TParam>(
  list: PagedList<TPage, TParam>,
  change: (items: TItem[], pageIndex: number) => TItem[],
): PagedList<TPage, TParam> {
  return { ...list, pages: list.pages.map((page, index) => ({ ...page, items: change(page.items, index) })) };
}

function contains<TItem extends Identified>(list: PagedList<{ items: TItem[] }, unknown>, id: string): boolean {
  return list.pages.some((page) => page.items.some((entry) => entry.id === id));
}

// Replaces the entry with the same ID; a list that does not contain it stays as it is.
export function replaceListItem<TItem extends Identified, TPage extends { items: TItem[] }, TParam>(
  list: PagedList<TPage, TParam> | undefined,
  item: TItem,
): PagedList<TPage, TParam> | undefined {
  if (list === undefined || !contains(list, item.id)) {
    return list;
  }
  return mapItems(list, (items: TItem[]) => items.map((entry) => (entry.id === item.id ? item : entry)));
}

export function removeListItem<TItem extends Identified, TPage extends { items: TItem[] }, TParam>(
  list: PagedList<TPage, TParam> | undefined,
  id: string,
): PagedList<TPage, TParam> | undefined {
  if (list === undefined || !contains(list, id)) {
    return list;
  }
  return mapItems(list, (items: TItem[]) => items.filter((entry) => entry.id !== id));
}

// New entries go to the start of the first page; what the list already knows is replaced in place.
export function prependListItem<TItem extends Identified, TPage extends { items: TItem[] }, TParam>(
  list: PagedList<TPage, TParam> | undefined,
  item: TItem,
): PagedList<TPage, TParam> | undefined {
  if (list === undefined || list.pages.length === 0) {
    return list;
  }
  if (contains(list, item.id)) {
    return replaceListItem(list, item);
  }
  return mapItems(list, (items: TItem[], pageIndex) => (pageIndex === 0 ? [item, ...items] : items));
}
