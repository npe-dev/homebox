import type { EntitySummary, TagSummary } from "~~/lib/api/types/data-contracts";
import type { UserClient } from "~~/lib/api/user";

type SearchOptions = {
  immediate?: boolean;
};

const PARENTS_PER_REQUEST = 50;

export function useItemSearch(client: UserClient, opts?: SearchOptions) {
  const query = ref("");
  const locations = ref<EntitySummary[]>([]);
  const tags = ref<TagSummary[]>([]);
  const results = ref<EntitySummary[]>([]);
  const includeArchived = ref(false);
  const isLoading = ref(false);
  // Set when the query or filters change while a search is running.
  let searchAgain = false;
  let hasSearched = false;

  async function fetchItems(q: string, parentIds: string[] = []): Promise<EntitySummary[] | null> {
    const { data, error } = await client.items.getAll({
      q,
      parentIds,
      tags: tags.value.map(t => t.id),
      includeArchived: includeArchived.value,
    });

    if (error || !data) {
      console.error("useItemSearch.search error:", error);
      return null;
    }
    return data.items ?? [];
  }

  /**
   * Items stored in the given locations, including items inside other items there.
   * The API matches one level at a time, so walk down until nothing new turns up.
   * The query is left out: a match may sit inside an item that doesn't match, and
   * the selector filters what it shows by the query anyway.
   */
  async function fetchStoredIn(parents: EntitySummary[]): Promise<EntitySummary[] | null> {
    const found = new Map<string, EntitySummary>();
    let level = parents.map(p => p.id);
    while (level.length > 0) {
      const next: string[] = [];
      // In chunks, as the ids go in the URL
      for (let i = 0; i < level.length; i += PARENTS_PER_REQUEST) {
        const items = await fetchItems("", level.slice(i, i + PARENTS_PER_REQUEST));
        if (!items) {
          return null;
        }
        for (const item of items) {
          if (!found.has(item.id)) {
            found.set(item.id, item);
            next.push(item.id);
          }
        }
      }
      level = next;
    }
    return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  watchDebounced(query, search, { debounce: 250, maxWait: 1000 });
  async function search(): Promise<boolean> {
    if (isLoading.value) {
      // Run again with the latest query and filters once this search completes
      searchAgain = true;
      return false;
    }

    isLoading.value = true;
    hasSearched = true;
    try {
      const items = locations.value.length > 0 ? await fetchStoredIn(locations.value) : await fetchItems(query.value);
      if (!items) {
        return false;
      }

      // These are for the old query or filters; the next search replaces them
      if (!searchAgain) {
        results.value = items;
      }
      return true;
    } finally {
      isLoading.value = false;

      if (searchAgain) {
        searchAgain = false;
        // Use nextTick to avoid potential recursion issues
        await nextTick();
        await search();
      }
    }
  }

  /** Only find items stored in the given location; no location finds everything. */
  function filterByLocation(location: () => EntitySummary | null | undefined) {
    watch(
      () => location()?.id,
      id => {
        locations.value = id ? [location()!] : [];
        // Before the first search there is nothing out of date to replace
        if (hasSearched) {
          results.value = [];
          triggerSearch();
        }
      },
      { immediate: true }
    );
  }

  async function triggerSearch(): Promise<boolean> {
    try {
      return await search();
    } catch (err) {
      console.error("triggerSearch error:", err);
      return false;
    }
  }

  if (opts?.immediate) {
    search()
      .then(success => {
        if (!success) {
          console.error("Initial search failed");
        }
      })
      .catch(err => {
        console.error("Initial search error:", err);
      });
  }

  return {
    query,
    results,
    locations,
    tags,
    isLoading,
    triggerSearch,
    filterByLocation,
  };
}
