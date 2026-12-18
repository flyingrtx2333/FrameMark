import { computed, ref } from 'vue'

export function useLibrarySelection() {
  const selecting = ref(false)
  const selectedIds = ref(new Set())

  const selectedCount = computed(() => selectedIds.value.size)

  function isSelected(id) {
    return selectedIds.value.has(id)
  }

  function toggleSelect(id) {
    const next = new Set(selectedIds.value)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    selectedIds.value = next
  }

  function toggleSelectAll(ids) {
    const list = ids.filter(Boolean)
    const allChosen = list.length > 0 && list.every((id) => selectedIds.value.has(id))
    selectedIds.value = allChosen ? new Set() : new Set(list)
  }

  function toggleSelectGroup(ids) {
    const list = ids.filter(Boolean)
    if (!list.length) return
    const next = new Set(selectedIds.value)
    const allChosen = list.every((id) => next.has(id))
    for (const id of list) {
      if (allChosen) next.delete(id)
      else next.add(id)
    }
    selectedIds.value = next
  }

  function setSelecting(value) {
    selecting.value = Boolean(value)
    if (!selecting.value) selectedIds.value = new Set()
  }

  function pruneSelection(validIds) {
    const valid = new Set(validIds)
    const next = new Set([...selectedIds.value].filter((id) => valid.has(id)))
    selectedIds.value = next
  }

  async function deleteSelected(ids, removeOne) {
    let deleted = 0
    let unbound = 0
    for (const id of ids) {
      const result = await removeOne(id)
      deleted += 1
      unbound += Number(result?.unboundProjectCount || 0)
    }
    return { deleted, unbound }
  }

  return {
    selecting,
    selectedIds,
    selectedCount,
    isSelected,
    toggleSelect,
    toggleSelectAll,
    toggleSelectGroup,
    setSelecting,
    pruneSelection,
    deleteSelected,
  }
}
