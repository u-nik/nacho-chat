// Listen, die seitenweise kommen (`cursorQueryOptions`): Die Antwort einer Aktion wird in ihren Cache eingetragen, damit die Ansicht ohne Nachladen stimmt.
interface Identified {
  id: string;
}

interface FetchedPage<TItem> {
  items: TItem[];
  nextCursor?: string | null;
}

// Holt eine Liste, die seitenweise kommt, bis zum Ende: für das Wenige, das die Oberfläche als Ganzes braucht. Liegt die erste Seite schon vor (Start), geht es hinter ihr weiter.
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

// Ersetzt den Eintrag mit derselben Kennung; eine Liste, die ihn nicht enthält, bleibt, wie sie ist.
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

// Neues steht am Anfang der ersten Seite; was die Liste schon kennt, wird an seiner Stelle ersetzt.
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
