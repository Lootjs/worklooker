<script setup lang="ts">
/** The scan mark: rings and a sweep line, which turns while a collection runs. */
defineProps<{ sweeping?: boolean }>();
</script>

<template>
  <svg class="radar" :class="{ sweeping }" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M20.5 12A8.5 8.5 0 1 1 12 3.5" />
    <path d="M16 12a4 4 0 1 1-4-4" />
    <path class="radar-sweep" d="M12 12 18 6" />
  </svg>
</template>
