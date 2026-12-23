<template>
  <!-- A report on paper. Outside the app's own markup, so the menus, the theme
       and the page's 25-row tables stay behind; @media print does the swap. -->
  <Teleport to="body">
    <div class="report-print v-theme--light">
      <header>
        <div class="brand">NetHelper</div>
        <h1>{{ report.title }}</h1>
        <p class="period">{{ report.period.label }}: {{ formatDay(report.period.from) }} to {{ formatDay(report.period.to) }} ({{ report.period.timeZone }})</p>
        <p class="muted made">{{ [...scope, madeText(report)].join(' · ') }}</p>
      </header>

      <div class="figures">
        <div v-for="h in report.headline" :key="h.key" class="figure">
          <div>{{ h.label }}</div>
          <strong>{{ formatValue(h.value, h.kind) }}</strong>
          <div v-if="h.detail" class="muted">{{ h.detail }}</div>
        </div>
      </div>

      <section v-for="s in series" :key="s.key" class="whole">
        <h2>{{ s.title }}</h2>
        <StatusDaysChart :points="s.points" />
        <p v-if="s.worst.length" class="muted">Most time not online: {{ s.worst.join('; ') }}.</p>
      </section>

      <section v-for="t in report.tables" :key="t.key">
        <h2>{{ t.title }}</h2>
        <p v-if="t.note" class="muted keep">{{ t.note }}</p>
        <p v-if="!t.rows.length">{{ t.empty || 'Nothing to show.' }}</p>
        <template v-else>
          <p v-if="t.columns.some((c) => c.kind === 'shares')" class="legend muted keep">
            <span v-for="p in SHARE_PARTS" :key="p.key"><i :class="`part-${p.key}`" />{{ p.label }}</span>
          </p>
          <table>
            <thead>
              <tr><th v-for="c in t.columns" :key="c.key" :class="`kind-${c.kind}`">{{ c.label }}</th></tr>
            </thead>
            <tbody>
              <tr v-for="(row, i) in t.rows" :key="i">
                <td v-for="c in t.columns" :key="c.key" :class="`kind-${c.kind}`">
                  <ShareBar v-if="c.kind === 'shares'" :shares="row[c.key]" />
                  <template v-else>{{ formatValue(row[c.key], c.kind) }}{{ c.kind === 'device' && !row[c.key].id ? ' (removed)' : '' }}</template>
                </td>
              </tr>
            </tbody>
          </table>
        </template>
      </section>

      <section v-if="report.notes.length">
        <h2>About these figures</h2>
        <ul><li v-for="n in report.notes" :key="n">{{ n }}</li></ul>
      </section>
    </div>
  </Teleport>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted } from 'vue'
import ShareBar from '@/components/reports/ShareBar.vue'
import StatusDaysChart from '@/components/reports/StatusDaysChart.vue'
import { SHARE_PARTS, formatDay, formatValue, madeText, worstDays } from '@/models/reports'

const props = defineProps({
  report: { type: Object, required: true },
  // The filters in words: ["Site: Harbor office"]
  scope: { type: Array, default: () => [] }
})

const series = computed(() => props.report.series.filter((s) => s.points.length).map((s) => ({ ...s, worst: worstDays(s.points) })))

// While this is mounted, printing prints it and nothing else on the page.
onMounted(() => document.documentElement.classList.add('printing-report'))
onBeforeUnmount(() => document.documentElement.classList.remove('printing-report'))
</script>

<!-- Not scoped: it also hides the rest of the page and restyles the chart. -->
<style>
.report-print { display: none; }

/* No size: the paper (Letter, A4, either way up) is chosen in the print dialog.
   The half inch around the text is .report-print's own padding, repeated on every
   page: a browser or a print dialog can drop the page's margins, not that. The
   page itself only keeps a strip for its number (Chrome and Edge 131+). */
@page report {
  margin: 0 0 0.4in;
  @bottom-right {
    padding-right: 0.5in;
    content: counter(page) ' / ' counter(pages);
    color: #555;
    font: 8pt Roboto, Arial, sans-serif;
    vertical-align: top;
  }
}

@media print {
  html.printing-report {
    background: #fff !important;
    color-scheme: light;
    overflow: visible !important;
  }
  html.printing-report body { background: #fff; }
  html.printing-report body > *:not(.report-print) { display: none !important; }

  .report-print {
    display: block;
    page: report;
    padding: 0.5in;
    -webkit-box-decoration-break: clone;
    box-decoration-break: clone;
    color: #111;
    background: #fff;
    font: 9pt/1.35 Roboto, Arial, sans-serif;
    /* Browsers leave backgrounds out of print unless told; the bars are backgrounds. */
    print-color-adjust: exact;
    -webkit-print-color-adjust: exact;
  }
  .report-print p { margin: 0 0 4pt; }
  .report-print .muted,
  .report-print .text-medium-emphasis { color: #555 !important; }
  .report-print .muted { font-size: 8pt; }

  .report-print header { margin-bottom: 10pt; padding-bottom: 6pt; border-bottom: 1.5pt solid #111; }
  .report-print .brand { color: #555; font-size: 8pt; letter-spacing: 0.06em; text-transform: uppercase; }
  .report-print h1 { margin: 0 0 2pt; font-size: 18pt; line-height: 1.2; }
  .report-print .period { font-size: 10pt; }
  .report-print .made::first-letter { text-transform: uppercase; }
  .report-print h2 { margin: 12pt 0 4pt; font-size: 11pt; break-after: avoid; }
  .report-print .keep { break-after: avoid; }
  .report-print .whole { break-inside: avoid; }

  .report-print .figures { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6pt; }
  .report-print .figures:has(> :nth-child(4):last-child) { grid-template-columns: repeat(4, 1fr); }
  .report-print .figure { padding: 5pt 7pt; border: 0.5pt solid #bbb; border-radius: 3pt; break-inside: avoid; }
  .report-print .figure strong { font-size: 14pt; }

  .report-print table { width: 100%; border-collapse: collapse; font-size: 8pt; }
  .report-print thead { display: table-header-group; }
  .report-print tr { break-inside: avoid; }
  .report-print th { border-bottom: 0.75pt solid #111; text-align: left; vertical-align: bottom; }
  .report-print td { border-bottom: 0.25pt solid #ccc; vertical-align: top; overflow-wrap: break-word; }
  .report-print :is(th, td) { padding: 2.5pt 3pt; }
  .report-print :is(.kind-number, .kind-percent, .kind-duration) { text-align: right; }
  .report-print td:is(.kind-number, .kind-percent, .kind-duration, .kind-date) { white-space: nowrap; }
  .report-print td.kind-shares { vertical-align: middle; }
  .report-print .share-bar { width: 42pt; }

  .report-print .legend { display: flex; flex-wrap: wrap; gap: 10pt; }
  .report-print .legend i { display: inline-block; width: 7pt; height: 7pt; margin-right: 3pt; border-radius: 1pt; }
  .report-print .part-online { background: rgb(var(--v-theme-success)); }
  .report-print .part-maintenance { background: rgb(var(--v-theme-info)); }
  .report-print .part-notMeasured { background: #d6d6d6; }
  /* On a black and white printer: offline is solid dark, warning is striped. */
  .report-print :is(.part-offline, .seg-offline) { background: #c62828; }
  .report-print :is(.part-warning, .seg-warning) { background: repeating-linear-gradient(135deg, #ffc107 0 2px, #8c5a00 2px 3px); }

  .report-print ul { margin: 0; padding-left: 12pt; font-size: 8pt; }
}
</style>
