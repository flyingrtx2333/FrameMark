<script setup>
defineProps({ name: { type: String, required: true } })
const paths = {
  settings: 'M4 6h16M4 12h16M4 18h16M8 3v6m8 0v6M10 15v6',
  star: 'm12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9Z',
  sparkles: 'm12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5Z',
  edit: 'm16 3 5 5M4 20l4-1L20 7a3.5 3.5 0 0 0-5-5L3 14Z',
  mic: 'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0Zm-3 6v1a6 6 0 0 0 12 0v-1M12 18v4m-4 0h8',
  audio: 'M4 11v2m4-6v10m4-14v18m4-14v10m4-6v2',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  play: 'm8 5 11 7-11 7Z',
  back: 'M19 12H5m7-7-7 7 7 7',
  reset: 'M3 11a9 9 0 1 1 2.6 7M3 4v7h7',
  import: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Zm0 0v6h6M12 18v-7m-3 3 3-3 3 3',
  history: 'M3 12a9 9 0 1 0 2.6-6.4M3 4v5h5m4-2v5l3 2',
  batch: 'M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1',
  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Zm0 0v6h6M8 12h8M8 16h6',
  scissors: 'M9.6 9.6 20 20M14 10l6-6M7 7l4 4M9 17a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm0-10a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  plus: 'M12 5v14M5 12h14',
  arrowUp: 'M12 19V5m-5 5 5-5 5 5',
  copy: 'M8 15H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v2M10 8h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Z',
  close: 'm6 6 12 12M18 6 6 18',
  expand: 'M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5',
  shrink: 'M3 8h5V3m8 0v5h5M3 16h5v5m8 0v-5h5',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  upload: 'M12 16V3m-5 5 5-5 5 5M4 16v5h16v-5',
  download: 'M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4',
  image: 'M3 3h18v18H3ZM3 16l6-6 4 4 3-3 5 5M16 7h.01',
  chevron: 'm6 9 6 6 6-6',
}
</script>
<template><svg class="wb-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="paths[name] || paths.file" /></svg></template>
