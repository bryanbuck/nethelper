<template>
  <div>
    <v-container fluid class="pa-4">
      <!-- Header -->
      <div class="d-flex align-center flex-wrap mb-4 ga-2">
        <div>
          <h1 class="text-h4 font-weight-bold">System Status</h1>
          <p class="text-body-2 text-medium-emphasis mb-0">
            How this NetHelper server is doing. Charts cover the last hour the server has kept in memory; the chart buttons show hourly totals over days.
          </p>
        </div>
        <v-spacer />
        <v-chip :color="modeChip.color" size="small" variant="tonal" :prepend-icon="modeChip.icon">
          {{ modeChip.label }}
        </v-chip>
        <span v-if="current" class="text-caption text-medium-emphasis" :title="fullTime(current.at)">
          sampled {{ ago(current.at) }}
        </span>
      </div>

      <v-alert v-if="store.error" type="warning" variant="tonal" density="compact" class="mb-4">
        {{ store.error }}<template v-if="store.mode === 'polling'"> · refreshing over HTTP every 15 s</template>
      </v-alert>

      <UpdateStatusCard class="mb-4" />

      <div v-if="!store.ready && store.mode !== 'error'" class="d-flex justify-center py-12">
        <v-progress-circular indeterminate color="primary" />
      </div>

      <template v-else-if="store.ready">
        <!-- Identity -->
        <div class="identity text-body-2 mb-4">
          <span><strong>NetHelper</strong> {{ info?.version }}</span>
          <span><strong>Node</strong> {{ info?.node }}</span>
          <span><strong>Up</strong> {{ formatDuration(current.process.uptimeSec) }}</span>
          <span :title="fullTime(info?.startedAt)"><strong>Started</strong> {{ shortTime(info?.startedAt) }}</span>
          <span><strong>Host</strong> {{ current.host.hostname }} · {{ current.host.platform }}</span>
          <span><strong>PID</strong> {{ current.process.pid }}</span>
        </div>

        <!-- Tiles -->
        <v-row dense class="mb-2">
          <v-col v-for="tile in tiles" :key="tile.key" cols="12" sm="6" md="4" xl="2">
            <v-card variant="outlined" class="tile">
              <div class="text-caption text-medium-emphasis">{{ tile.label }}</div>
              <div class="d-flex flex-wrap align-baseline ga-2">
                <span class="text-h5 font-weight-medium">{{ tile.value }}</span>
                <span v-if="tile.detail" class="text-caption text-medium-emphasis">{{ tile.detail }}</span>
              </div>
              <div class="d-flex flex-wrap align-center ga-2">
                <LiveSparkline
                  :points="tile.points"
                  :value-key="tile.key"
                  :format="tile.format"
                  :label="tile.label"
                  :width="200"
                  :height="32"
                />
                <span
                  v-if="tile.peak"
                  class="peak text-subtitle-1"
                  :title="`Highest in the last hour, at ${shortClock(tile.peak.at)}`"
                >
                  peak <span class="font-weight-medium">{{ tile.format(tile.peak.value) }}</span>
                </span>
              </div>
            </v-card>
          </v-col>
        </v-row>

        <v-row dense>
          <!-- Cloud integrations -->
          <v-col cols="12">
            <v-card variant="outlined">
              <v-card-title class="text-subtitle-1 d-flex flex-wrap align-center ga-2">
                Cloud integrations
                <v-spacer />
                <router-link to="/settings?tab=credentials" class="text-caption">Settings</router-link>
              </v-card-title>
              <v-card-text>
                <div v-if="!slow" class="text-medium-emphasis">Reading…</div>
                <SectionError :value="clouds" />
                <div v-if="Array.isArray(clouds) && !clouds.length" class="text-medium-emphasis">No cloud integrations are set up.</div>
                <v-row v-if="Array.isArray(clouds) && clouds.length" dense>
                  <v-col v-for="c in clouds" :key="c.integrationId" cols="12" md="6" xl="4">
                    <div class="cloud" :class="`cloud--${cloudHealth(c.health.state).color}`">
                      <div class="d-flex flex-wrap align-center ga-2">
                        <v-chip :color="cloudHealth(c.health.state).color" size="small" variant="tonal" :prepend-icon="cloudHealth(c.health.state).icon">
                          {{ cloudHealth(c.health.state).label }}
                        </v-chip>
                        <span class="text-body-1 font-weight-medium">{{ c.name }}</span>
                        <span class="text-caption text-medium-emphasis">{{ cloudProviderLabel(c.provider) }} · {{ formatNumber(c.devices) }} devices</span>
                        <v-spacer />
                        <LiveSparkline
                          v-if="c.api"
                          :points="c.api.perMinute"
                          value-key="calls"
                          :format="(v) => `${Math.round(v)}/min`"
                          :label="`${c.name}: calls per minute, last hour`"
                          :width="140"
                          :height="28"
                        />
                        <v-btn
                          icon="mdi-chart-bar"
                          variant="text"
                          size="x-small"
                          :aria-label="`${c.name}: API calls over time`"
                          title="API calls over time"
                          @click="openTrend('cloud', cloudTrendKey(c.integrationId), `${c.name}: API calls`)"
                        />
                      </div>
                      <div class="text-caption mt-1" :class="c.health.state === 'ok' ? 'text-medium-emphasis' : `text-${cloudHealth(c.health.state).color}`">
                        {{ c.health.reason }}
                      </div>
                      <v-alert
                        v-if="quotaSharedNote(c.api, now)"
                        type="warning"
                        variant="tonal"
                        density="compact"
                        class="my-2 text-body-2"
                      >
                        {{ quotaSharedNote(c.api, now) }}
                      </v-alert>
                      <dl class="facts mt-2">
                        <dt>API calls (1 h)</dt>
                        <dd>{{ cloudCallsText(c.api?.hour) }}</dd>
                        <template v-if="quotaInfo(c.api?.quota, now)">
                          <dt>Cloud quota</dt>
                          <dd :class="quotaInfo(c.api.quota, now).tone ? `text-${quotaInfo(c.api.quota, now).tone}` : ''">
                            {{ quotaInfo(c.api.quota, now).text }}
                            <v-progress-linear
                              v-if="quotaInfo(c.api.quota, now).share != null"
                              :model-value="quotaInfo(c.api.quota, now).share * 100"
                              :color="quotaInfo(c.api.quota, now).tone || 'primary'"
                              height="4"
                              rounded
                              class="mt-1"
                              :aria-label="`${c.name}: share of the cloud's request quota used`"
                            />
                            <div class="text-caption text-medium-emphasis">as of {{ ago(c.api.quota.observedAt) }}</div>
                          </dd>
                        </template>
                        <template v-if="c.api?.contexts?.length">
                          <dt>Busiest</dt>
                          <dd>{{ cloudContextsText(c.api.contexts) }}</dd>
                        </template>
                        <dt>Last success</dt>
                        <dd :title="fullTime(c.api?.lastSuccessAt)">{{ c.api?.lastSuccessAt ? ago(c.api.lastSuccessAt) : 'none since the server started' }}</dd>
                        <template v-if="c.api?.lastError">
                          <dt>Last error</dt>
                          <dd :title="fullTime(c.api.lastError.at)">
                            {{ ago(c.api.lastError.at) }} · {{ c.api.lastError.context.replace(/_/g, ' ') }}<template v-if="c.api.lastError.status"> · HTTP {{ c.api.lastError.status }}</template>
                            <div v-if="c.api.lastError.message" class="text-caption text-medium-emphasis">{{ c.api.lastError.message }}</div>
                          </dd>
                        </template>
                        <dt>Last sync</dt>
                        <dd :title="fullTime(c.lastSync?.at)">
                          <template v-if="c.lastSync">
                            <span :class="{ 'text-error': c.lastSync.status === 'failed' }">
                              {{ c.lastSync.status === 'failed' ? 'failed' : 'succeeded' }} {{ ago(c.lastSync.at) }}
                            </span>
                            <div v-if="c.lastSync.status === 'failed'" class="text-caption text-medium-emphasis">
                              {{ c.lastSync.succeededAt ? `last success ${ago(c.lastSync.succeededAt)}` : 'no success yet' }}
                            </div>
                          </template>
                          <template v-else>never</template>
                        </dd>
                        <dt>Status refresh</dt>
                        <dd :title="fullTime(c.statusCheckedAt)">{{ c.statusCheckedAt ? ago(c.statusCheckedAt) : 'never' }}</dd>
                        <template v-if="c.syncAlert">
                          <dt>Sync alert</dt>
                          <dd>
                            <router-link :to="`/alerts`" class="text-error">{{ c.syncAlert.title }}</router-link>
                            <span class="text-caption text-medium-emphasis"> · {{ c.syncAlert.status }}</span>
                          </dd>
                        </template>
                        <template v-if="c.stream">
                          <dt>Event stream</dt>
                          <dd>
                            <v-chip :color="STREAM_STATE_COLORS[c.stream.state] || 'grey'" size="x-small" variant="tonal">{{ c.stream.state }}</v-chip>
                            <span v-if="c.stream.lastMessageAt" class="text-caption text-medium-emphasis"> · last message {{ ago(c.stream.lastMessageAt) }}</span>
                          </dd>
                        </template>
                      </dl>
                    </div>
                  </v-col>
                </v-row>
                <div v-if="Array.isArray(clouds) && clouds.length" class="text-caption text-medium-emphasis mt-2">
                  Calls this server made to each cloud in the last hour, and the request quota the cloud reported on its last reply.
                  When a cloud says its quota is used up, NetHelper holds calls to it until the quota resets. The last hour is
                  kept in memory and starts over when the server restarts; the chart button shows hourly totals kept in the database.
                </div>
              </v-card-text>
            </v-card>
          </v-col>

          <!-- Queues -->
          <v-col cols="12" lg="7">
            <v-card variant="outlined" class="h-100">
              <v-card-title class="text-subtitle-1">Job queues</v-card-title>
              <SectionError :value="current.queues" />
              <v-table v-if="Array.isArray(current.queues)" density="compact" class="table-stack">
                <thead>
                  <tr>
                    <th>Queue</th>
                    <th class="text-end">Waiting</th>
                    <th class="text-end">Active</th>
                    <th class="text-end">Delayed</th>
                    <th class="text-end">Failed</th>
                    <th class="text-end" title="Jobs this process finished in the last interval, per minute">Done/min</th>
                    <th>Next scheduled</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="q in current.queues" :key="q.name">
                    <td>
                      {{ queueLabel(q.name) }}
                      <v-chip v-if="q.paused" size="x-small" color="warning" variant="tonal" class="ml-1">paused</v-chip>
                    </td>
                    <template v-if="q.error">
                      <td colspan="5" class="text-error" data-label="Error">{{ q.error }}</td>
                    </template>
                    <template v-else>
                      <td class="text-end" data-label="Waiting">{{ formatNumber(q.waiting) }}</td>
                      <td class="text-end" data-label="Active">{{ formatNumber(q.active) }}</td>
                      <td class="text-end" data-label="Delayed">{{ formatNumber(q.delayed) }}</td>
                      <td class="text-end" :class="{ 'text-error': q.failed }" data-label="Failed">{{ formatNumber(q.failed) }}</td>
                      <td class="text-end" data-label="Done/min">
                        {{ rate(q.completedInInterval) }}
                        <span v-if="q.failedInInterval" class="text-error">· {{ rate(q.failedInInterval) }} failed</span>
                      </td>
                    </template>
                    <td class="text-no-wrap" data-label="Next scheduled">{{ nextRun(q.name) }}</td>
                  </tr>
                </tbody>
              </v-table>
            </v-card>
          </v-col>

          <!-- Process & host -->
          <v-col cols="12" lg="5">
            <v-card variant="outlined" class="h-100">
              <v-card-title class="text-subtitle-1">Process &amp; host</v-card-title>
              <v-card-text>
                <dl class="facts">
                  <dt>Heap</dt><dd>{{ formatBytes(current.process.heapUsed) }} of {{ formatBytes(current.process.heapTotal) }}</dd>
                  <dt>External</dt><dd>{{ formatBytes(current.process.external) }}</dd>
                  <dt>Event loop</dt><dd>p50 {{ formatMs(current.eventLoop.p50Ms) }} · p99 {{ formatMs(current.eventLoop.p99Ms) }} · max {{ formatMs(current.eventLoop.maxMs) }}</dd>
                  <dt>Requests</dt><dd>{{ httpLine }}</dd>
                  <dt>Load</dt><dd>{{ current.host.load1.toFixed(2) }} · {{ current.host.load5.toFixed(2) }} · {{ current.host.load15.toFixed(2) }} on {{ current.host.cpus }} CPUs</dd>
                  <dt>Host memory</dt><dd>{{ formatBytes(current.host.totalMem - current.host.freeMem) }} of {{ formatBytes(current.host.totalMem) }} used ({{ formatPercent(share(current.host.totalMem - current.host.freeMem, current.host.totalMem)) }})</dd>
                  <dt>Host up</dt><dd>{{ formatDuration(current.host.uptimeSec) }}</dd>
                </dl>
                <template v-if="storage && !storage.error">
                  <div class="text-overline mt-2">Storage</div>
                  <dl class="facts">
                    <template v-for="v in storage.volumes" :key="v.label">
                      <dt :title="v.path">{{ v.label }}</dt>
                      <dd v-if="v.error" class="text-medium-emphasis">{{ v.error }}</dd>
                      <dd v-else>
                        {{ formatBytes(v.free) }} free of {{ formatBytes(v.total) }}
                        <v-progress-linear
                          :model-value="share(v.total - v.free, v.total)"
                          :color="share(v.total - v.free, v.total) > 90 ? 'error' : 'primary'"
                          height="4"
                          rounded
                          class="mt-1"
                        />
                      </dd>
                    </template>
                    <dt>Config backups</dt><dd>{{ formatBytes(storage.configBackupBytes) }} in {{ formatNumber(storage.configBackupFiles) }} files</dd>
                    <dt>Scope backups</dt><dd>{{ formatBytes(storage.scopeBackupBytes) }} in {{ formatNumber(storage.scopeBackups) }}</dd>
                  </dl>
                </template>
                <SectionError :value="storage" />
              </v-card-text>
            </v-card>
          </v-col>

          <!-- Database -->
          <v-col cols="12" md="6" lg="4">
            <v-card variant="outlined" class="h-100">
              <v-card-title class="text-subtitle-1">PostgreSQL</v-card-title>
              <v-card-text>
                <SectionError :value="database" />
                <template v-if="database && !database.error">
                  <dl class="facts">
                    <dt>Size</dt><dd>{{ formatBytes(database.size) }}</dd>
                    <dt>Connections</dt><dd>{{ database.connections }} ({{ database.activeConnections }} active) of {{ database.maxConnections }}</dd>
                    <dt>Version</dt><dd>{{ database.version }}</dd>
                    <template v-if="database.queries">
                      <dt>Slow queries</dt>
                      <dd :class="slowQueryNote(database.queries).tone ? `text-${slowQueryNote(database.queries).tone}` : ''">
                        {{ slowQueryNote(database.queries).text }}
                      </dd>
                    </template>
                  </dl>
                  <div
                    v-for="q in (database.queries?.slowest || [])"
                    :key="q.at + q.query"
                    class="slow-query text-caption text-medium-emphasis"
                  >
                    {{ formatSpan(q.durationMs) }} · {{ timeAgo(q.at) }} · <code>{{ q.query }}</code>
                  </div>
                  <v-table density="compact" class="table-stack mt-2">
                    <thead><tr><th>Largest tables</th><th class="text-end">Size</th><th class="text-end">~Rows</th></tr></thead>
                    <tbody>
                      <tr v-for="t in database.tables" :key="t.name">
                        <td>{{ t.name }}</td>
                        <td class="text-end" data-label="Size">{{ formatBytes(t.bytes) }}</td>
                        <td class="text-end" data-label="~Rows">{{ t.rows == null ? '—' : formatNumber(t.rows) }}</td>
                      </tr>
                    </tbody>
                  </v-table>
                </template>
                <div v-if="!slow" class="text-medium-emphasis">Reading…</div>
              </v-card-text>
            </v-card>
          </v-col>

          <!-- Redis -->
          <v-col cols="12" md="6" lg="4">
            <v-card variant="outlined" class="h-100">
              <v-card-title class="text-subtitle-1">Redis</v-card-title>
              <v-card-text>
                <SectionError :value="redis" />
                <dl v-if="redis && !redis.error" class="facts">
                  <dt>Memory</dt><dd>{{ formatBytes(redis.usedMemory) }} (peak {{ formatBytes(redis.peakMemory) }})<template v-if="redis.maxMemory"> of {{ formatBytes(redis.maxMemory) }}</template></dd>
                  <dt>Clients</dt><dd>{{ formatNumber(redis.clients) }}</dd>
                  <dt>Ops/s</dt><dd>{{ formatNumber(redis.opsPerSec) }}</dd>
                  <dt>Version</dt><dd>{{ redis.version }}</dd>
                  <dt>Up</dt><dd>{{ formatDuration(redis.uptimeSec) }}</dd>
                </dl>
                <div v-if="!slow" class="text-medium-emphasis">Reading…</div>
              </v-card-text>
            </v-card>
          </v-col>

          <!-- Subsystems -->
          <v-col cols="12" md="6" lg="4">
            <v-card variant="outlined" class="h-100">
              <v-card-title class="text-subtitle-1">Real-time &amp; monitors</v-card-title>
              <v-card-text>
                <dl class="facts">
                  <template v-if="!current.sockets.error">
                    <dt>Sockets</dt><dd>{{ current.sockets.connections }} from {{ current.sockets.users }} user(s)</dd>
                    <dt>Watching this page</dt><dd>{{ current.sockets.watchers }}</dd>
                  </template>
                  <template v-if="subsystems && !subsystems.error">
                    <dt>Live monitor</dt>
                    <dd v-if="!subsystems.liveMonitor.enabled" class="text-medium-emphasis">Disabled</dd>
                    <dd v-else>
                      {{ subsystems.liveMonitor.connected }} of {{ subsystems.liveMonitor.monitors }} connected
                      · {{ subsystems.liveMonitor.always }} always-on · limit {{ subsystems.liveMonitor.limit }}
                    </dd>
                    <dt>Live tabs</dt><dd>{{ subsystems.liveView.devices }} device(s), {{ subsystems.liveView.viewers }} viewer(s)</dd>
                    <dt>Alert settles</dt><dd>{{ subsystems.alertSettles }} pending</dd>
                    <dt>AI steps</dt>
                    <dd v-if="!subsystems.ai" class="text-medium-emphasis">Not set up</dd>
                    <dd v-else-if="subsystems.ai.error" class="text-medium-emphasis">{{ subsystems.ai.error }}</dd>
                    <dd v-else>
                      {{ subsystems.ai.enabled ? 'On' : 'Off' }} · today {{ budgetText(subsystems.ai.today.tokens, subsystems.ai.budgets.daily) }}
                      · {{ subsystems.ai.lastHour.calls }}/{{ subsystems.ai.lastHour.cap }} calls this hour
                    </dd>
                  </template>
                </dl>
                <SectionError :value="current.sockets" />
                <SectionError :value="subsystems" />
                <template v-if="subsystems && !subsystems.error">
                  <div class="text-overline mt-2">Cloud event streams</div>
                  <div v-if="!subsystems.cloudStreams.enabled" class="text-medium-emphasis">Disabled (CLOUD_STREAM_ENABLED)</div>
                  <div v-else-if="!subsystems.cloudStreams.streams.length" class="text-medium-emphasis">None open</div>
                  <div v-for="s in subsystems.cloudStreams.streams" :key="s.integrationId" class="d-flex flex-wrap align-center ga-2 py-1">
                    <v-chip :color="STREAM_STATE_COLORS[s.state] || 'grey'" size="x-small" variant="tonal">{{ s.state }}</v-chip>
                    <span class="text-body-2">{{ s.label }}</span>
                    <v-spacer />
                    <span class="text-caption text-medium-emphasis" :title="s.lastError || ''">
                      {{ s.devices }} devices<template v-if="s.lastMessageAt"> · {{ ago(s.lastMessageAt) }}</template>
                    </span>
                  </div>
                </template>
              </v-card-text>
            </v-card>
          </v-col>

          <!-- Ping monitor -->
          <v-col cols="12" md="6" lg="4">
            <v-card variant="outlined" class="h-100">
              <v-card-title class="text-subtitle-1 d-flex flex-wrap align-center ga-2">
                Ping monitor
                <v-spacer />
                <v-chip v-if="ping && ping.enabled && pingModeNow" :color="pingMode(pingModeNow).color" size="small" variant="tonal">
                  {{ pingMode(pingModeNow).label }}
                </v-chip>
              </v-card-title>
              <v-card-text>
                <div v-if="!slow" class="text-medium-emphasis">Reading…</div>
                <SectionError :value="ping" />
                <div v-if="ping && ping.enabled === false" class="text-medium-emphasis">Disabled (PING_MONITOR_ENABLED)</div>
                <template v-if="ping && ping.enabled">
                  <div v-if="!ping.last" class="text-medium-emphasis mb-2">No sweep has finished since the server started.</div>
                  <template v-else>
                    <div class="d-flex flex-wrap align-end ga-3 mb-1">
                      <div>
                        <div class="text-overline">Last sweep</div>
                        <div class="text-h6">
                          {{ formatSeconds(ping.last.durationMs) }}
                          <span class="text-body-2 text-medium-emphasis">
                            of {{ formatSeconds(ping.config.intervalMs) }} · {{ ago(ping.last.at) }}
                          </span>
                        </div>
                      </div>
                      <v-spacer />
                      <LiveSparkline
                        :points="ping.hour"
                        value-key="durationMs"
                        :format="formatSeconds"
                        label="Sweep duration, last hour"
                        :width="140"
                      />
                    </div>
                    <v-progress-linear
                      :model-value="Math.min(100, ping.last.utilization * 100)"
                      :color="shareColor(ping.last.utilization)"
                      height="6"
                      rounded
                      class="mb-3"
                      :aria-label="`Last sweep used ${formatShare(ping.last.utilization)} of its interval`"
                    />
                  </template>
                  <dl class="facts">
                    <template v-if="ping.running">
                      <dt>Running now</dt>
                      <dd>{{ formatNumber(ping.running.done) }} of {{ formatNumber(ping.running.total) }} devices</dd>
                    </template>
                    <template v-if="ping.last">
                      <dt>Result</dt>
                      <dd>
                        {{ formatNumber(ping.last.answered) }} answered · {{ formatNumber(ping.last.missed) }} silent
                        <span class="text-medium-emphasis">({{ formatNumber(ping.last.knownOffline) }} already offline)</span>
                      </dd>
                    </template>
                    <dt>Interval used</dt>
                    <dd>
                      typically {{ formatShare(ping.utilization.hour.median) }}, worst {{ formatShare(ping.utilization.hour.p95) }} (1 h)
                      <template v-if="ping.utilization.day.sweeps > ping.utilization.hour.sweeps">
                        · {{ formatShare(ping.utilization.day.median) }}, {{ formatShare(ping.utilization.day.p95) }} (24 h)
                      </template>
                    </dd>
                    <dt>Last 24 h</dt>
                    <dd>
                      <span :class="{ 'text-error': ping.overruns }">{{ ping.overruns }} over the interval</span>
                      · {{ ping.late }} late start(s)
                      · {{ ping.tightened }} on loosened rules<template v-if="ping.lastTightenedAt"> (last {{ shortTime(ping.lastTightenedAt) }})</template>
                    </dd>
                    <dt>Devices</dt>
                    <dd>
                      {{ formatNumber(ping.devices.total) }} with an address: {{ formatNumber(ping.devices.online) }} answering
                      · {{ formatNumber(ping.devices.offline) }} offline
                      <template v-if="ping.devices.watched">
                        <span class="text-medium-emphasis">
                          (including {{ formatNumber(ping.devices.watched) }} watched devices, {{ formatNumber(ping.devices.watchedOffline) }} of them offline)
                        </span>
                      </template>
                      <div v-if="ping.devices.turnedOff" class="text-medium-emphasis">
                        {{ formatNumber(ping.devices.turnedOff) }} more with ping turned off (not pinged, not counted)
                      </div>
                    </dd>
                    <dt>Offline devices cost</dt>
                    <dd>
                      {{ formatSeconds(ping.standingOfflineMs) }} of every sweep
                      <span class="text-medium-emphasis">(room for {{ formatNumber(ping.headroom.standingOffline) }})</span>
                    </dd>
                    <dt>Rules</dt>
                    <dd>
                      {{ ping.config.attempts }} attempt(s), {{ ping.config.timeoutSec }} s timeout, {{ ping.config.slots }} at once;
                      offline after {{ ping.config.failureThreshold }} missed sweeps
                      <template v-if="!ping.config.adaptive">· fast rules off (PING_MONITOR_ADAPTIVE)</template>
                    </dd>
                  </dl>
                  <div class="text-overline mt-2">Capacity</div>
                  <div class="text-body-2">{{ pingHeadroomText(ping.headroom, ping.devices.total) }}</div>
                  <div class="text-body-2">{{ pingTrendText(ping.trend) }}</div>
                  <div class="text-caption text-medium-emphasis mt-1">
                    <template v-if="ping.capacity.ready">
                      The near-capacity alert looks at the last 6 hours: typically {{ formatShare(ping.capacity.median) }} of the interval
                      (alerts at {{ formatShare(ping.capacity.threshold) }}).
                    </template>
                    <template v-else>The near-capacity alert needs 6 hours of sweeps before it judges. History is kept in memory.</template>
                  </div>
                </template>
              </v-card-text>
            </v-card>
          </v-col>

          <!-- Scheduled work -->
          <v-col cols="12" md="6" lg="4">
            <v-card variant="outlined" class="h-100">
              <v-card-title class="text-subtitle-1">Scheduled work</v-card-title>
              <v-card-text>
                <div v-if="!slow" class="text-medium-emphasis">Reading…</div>
                <SectionError :value="subsystems" />
                <template v-if="jobs">
                  <div v-if="!jobs.length" class="text-medium-emphasis">Nothing is scheduled.</div>
                  <div v-for="job in jobs" :key="job.name" class="mb-3">
                    <div class="d-flex flex-wrap align-baseline ga-2">
                      <span class="text-body-2 font-weight-medium">{{ job.label }}</span>
                      <v-chip v-if="job.running" size="x-small" color="info" variant="tonal">
                        Running since {{ shortTime(job.running.startedAt) }}
                      </v-chip>
                      <v-spacer />
                      <span v-if="job.last" class="text-body-2 text-no-wrap">
                        {{ formatSpan(job.last.durationMs) }}
                        <span class="text-medium-emphasis">
                          <template v-if="job.intervalMs">of {{ formatSpan(job.intervalMs) }}</template>
                          · {{ ago(job.last.at) }}<template v-if="job.last.manual"> (manual)</template>
                        </span>
                      </span>
                      <span v-else-if="job.intervalMs" class="text-body-2 text-medium-emphasis text-no-wrap">every {{ formatSpan(job.intervalMs) }}</span>
                      <v-btn
                        icon="mdi-chart-bar"
                        variant="text"
                        size="x-small"
                        :aria-label="`${job.label}: runs over time`"
                        title="Runs over time"
                        @click="openTrend('job', job.name, `${job.label}: runs`)"
                      />
                    </div>
                    <v-progress-linear
                      v-if="job.last && job.last.utilization != null && !job.last.manual"
                      :model-value="Math.min(100, job.last.utilization * 100)"
                      :color="shareColor(job.last.utilization)"
                      height="4"
                      rounded
                      class="my-1"
                      :aria-label="`The last ${job.label} run used ${formatShare(job.last.utilization)} of its interval`"
                    />
                    <div class="text-caption" :class="jobNote(job).tone ? `text-${jobNote(job).tone}` : 'text-medium-emphasis'">
                      {{ jobNote(job).text }}
                    </div>
                  </div>
                  <div class="text-caption text-medium-emphasis">
                    How long each recurring job's last run took against the time between runs. A run that would overlap
                    the one before is skipped. The last day is kept in memory and starts over when the server restarts;
                    the chart button shows hourly totals kept in the database.
                  </div>
                </template>
              </v-card-text>
            </v-card>
          </v-col>

          <!-- Usage -->
          <v-col cols="12">
            <v-card variant="outlined">
              <v-card-title class="text-subtitle-1">Usage</v-card-title>
              <v-card-text>
                <SectionError :value="usage" />
                <div v-if="!slow" class="text-medium-emphasis">Reading…</div>
                <v-row v-if="usage && !usage.error" dense>
                  <v-col cols="12" sm="6" md="3">
                    <div class="text-overline">Devices</div>
                    <div class="text-h5">{{ formatNumber(usage.devices.total) }}</div>
                    <div class="text-body-2">
                      <span class="text-success">{{ usage.devices.online }} online</span> ·
                      <span class="text-error">{{ usage.devices.offline }} offline</span> ·
                      <span class="text-warning">{{ usage.devices.warning }} warning</span>
                      <template v-if="usage.devices.unknown"> · {{ usage.devices.unknown }} unknown</template>
                    </div>
                    <div class="text-caption text-medium-emphasis">{{ vendorLine }}</div>
                  </v-col>
                  <v-col cols="12" sm="6" md="3">
                    <div class="text-overline">Users</div>
                    <div class="text-h5">{{ formatNumber(sum(usage.users)) }}</div>
                    <div class="text-body-2">{{ countsLine(usage.users) }}</div>
                    <div class="text-caption text-medium-emphasis">{{ usage.automations }} automation(s)</div>
                  </v-col>
                  <v-col cols="12" sm="6" md="3">
                    <div class="text-overline">Unresolved alerts</div>
                    <div class="text-h5">{{ formatNumber((usage.alerts.open || 0) + (usage.alerts.acknowledged || 0)) }}</div>
                    <div class="text-body-2">{{ usage.alerts.open || 0 }} open · {{ usage.alerts.acknowledged || 0 }} acknowledged</div>
                    <router-link to="/alerts" class="text-caption">View alerts</router-link>
                  </v-col>
                  <v-col cols="12" sm="6" md="3">
                    <div class="text-overline">Last 24 hours</div>
                    <div class="text-body-2">Automation runs: {{ countsLine(usage.last24h.executions) || 'none' }}</div>
                    <div class="text-body-2">Config backups: {{ countsLine(usage.last24h.backups) || 'none' }}</div>
                    <div class="text-body-2">Device events: {{ formatNumber(usage.last24h.deviceEvents) }}</div>
                  </v-col>
                </v-row>
              </v-card-text>
            </v-card>
          </v-col>
        </v-row>
      </template>
    </v-container>
    <SystemTrendDialog
      v-model="trend.open"
      :kind="trend.kind"
      :trend-key="trend.key"
      :title="trend.title"
    />
  </div>
</template>

<script setup>
import { computed, h, ref, onMounted, onBeforeUnmount } from 'vue'
import { budgetText } from '@/models/ai'
import { useSystemStore } from '@/stores/system'
import { useWebSocket } from '@/composables/useWebSocket'
import LiveSparkline from '@/components/devices/LiveSparkline.vue'
import UpdateStatusCard from '@/components/system/UpdateStatusCard.vue'
import SystemTrendDialog from '@/components/system/SystemTrendDialog.vue'
import {
  formatBytes, formatDuration, formatNumber, formatPercent, formatMs,
  perMinute, peakOf, share, queueLabel, STREAM_STATE_COLORS,
  pingMode, formatSeconds, formatShare, shareColor, pingHeadroomText, pingTrendText,
  formatSpan, jobNote, slowQueryNote,
  cloudHealth, quotaInfo, quotaSharedNote, cloudCallsText, cloudContextsText, cloudTrendKey
} from '@/models/system'
import { cloudProviderLabel } from '@/models/vendors'
import { timeAgo } from '@/models/activity'

useWebSocket()
const store = useSystemStore()

const info = computed(() => store.info)
const current = computed(() => store.current)
const slow = computed(() => store.slow)
const database = computed(() => slow.value?.database)
const redis = computed(() => slow.value?.redis)
const storage = computed(() => slow.value?.storage)
const usage = computed(() => slow.value?.usage)
const subsystems = computed(() => slow.value?.subsystems)
// Cloud integrations (health, API calls, quota); absent on a backend older than this page.
const clouds = computed(() => slow.value?.cloudIntegrations ?? null)
// The ping monitor's section, or the subsystems' error when the whole read failed.
const ping = computed(() => (subsystems.value?.error ? subsystems.value : subsystems.value?.pingMonitor))
// Recurring background work (run timing); absent on a backend older than this page.
const jobs = computed(() => (subsystems.value?.error ? null : subsystems.value?.jobs || null))
// The hourly trend dialog (GET /system/history), one at a time.
const trend = ref({ open: false, kind: 'cloud', key: null, title: '' })
function openTrend(kind, key, title) {
  trend.value = { open: true, kind, key, title }
}

const pingModeNow = computed(() => ping.value?.running?.mode || ping.value?.last?.mode)

// A section whose source failed shows why, in place of its numbers.
const SectionError = (props) => props.value?.error
  ? h('div', { class: 'text-error text-body-2 px-4 pb-2' }, `Unavailable: ${props.value.error}`)
  : null
SectionError.props = ['value']

const MODE_CHIPS = {
  live: { label: 'Live', color: 'success', icon: 'mdi-access-point' },
  polling: { label: 'Polling', color: 'warning', icon: 'mdi-refresh' },
  loading: { label: 'Connecting', color: 'info', icon: 'mdi-timer-sand' },
  error: { label: 'Unavailable', color: 'error', icon: 'mdi-alert-circle' },
  idle: { label: 'Idle', color: 'grey', icon: 'mdi-pause' }
}
const modeChip = computed(() => MODE_CHIPS[store.mode] || MODE_CHIPS.idle)

const intervalMs = computed(() => current.value?.intervalMs || info.value?.intervalMs || 5000)
const rate = (count) => {
  const value = perMinute(count, intervalMs.value)
  return value == null ? '—' : (value >= 10 ? Math.round(value) : value.toFixed(1))
}

const tiles = computed(() => {
  const c = current.value
  const points = store.history
  const perMin = (p) => perMinute(p, intervalMs.value)
  return [
    { key: 'cpu', label: 'CPU (of one core)', value: formatPercent(c.process.cpuPercent, 1), points, format: (v) => formatPercent(v, 1) },
    { key: 'rss', label: 'Memory (RSS)', value: formatBytes(c.process.rss), detail: `heap ${formatBytes(c.process.heapUsed)}`, points, format: formatBytes },
    { key: 'loopP99', label: 'Event-loop lag p99', value: formatMs(c.eventLoop.p99Ms), points, format: formatMs },
    {
      key: 'rpm',
      label: 'API requests / min',
      value: rate(c.http.requests),
      detail: c.http.status5xx ? `${c.http.status5xx} errors` : (c.http.p95Ms != null ? `p95 ${formatMs(c.http.p95Ms)}` : ''),
      points: points.map((p) => ({ at: p.at, rpm: perMin(p.requests) })),
      format: (v) => `${Math.round(v)}/min`
    },
    {
      key: 'sockets',
      label: 'Connected sockets',
      value: c.sockets.error ? '—' : formatNumber(c.sockets.connections),
      detail: c.sockets.error ? '' : `${c.sockets.users} user(s)`,
      points,
      format: formatNumber
    },
    { key: 'backlog', label: 'Queue backlog', value: formatNumber(c.queueBacklog), detail: 'waiting + active + delayed', points, format: formatNumber }
  ].map((tile) => ({ ...tile, peak: peakOf(tile.points, tile.key) }))
})

const httpLine = computed(() => {
  const http = current.value.http
  const parts = [`${rate(http.requests)}/min`]
  if (http.p50Ms != null) parts.push(`p50 ${formatMs(http.p50Ms)}`, `p95 ${formatMs(http.p95Ms)}`)
  parts.push(`${http.status4xx} 4xx`, `${http.status5xx} 5xx`)
  if (http.rateLimited) parts.push(`${http.rateLimited} rate-limited`)
  return `${parts.join(' · ')} (last ${Math.round(intervalMs.value / 1000)} s)`
})

const sum = (counts) => Object.values(counts || {}).reduce((a, b) => a + b, 0)
const countsLine = (counts) => Object.entries(counts || {}).map(([k, n]) => `${n} ${k}`).join(' · ')
const vendorLine = computed(() => countsLine(usage.value?.devices?.byVendor))

function nextRun(name) {
  const schedules = slow.value?.schedules
  if (!Array.isArray(schedules)) return '—'
  const entry = schedules.find((s) => s.name === name)
  if (!entry || entry.error) return entry?.error ? 'unavailable' : '—'
  if (!entry.nextRunAt) return '—'
  return `${shortTime(entry.nextRunAt)}${entry.repeatable > 1 ? ` (${entry.repeatable} schedules)` : ''}`
}

// Relative times tick while the page is open.
const now = ref(Date.now())
let ticker = null
onMounted(() => {
  store.watch()
  ticker = setInterval(() => { now.value = Date.now() }, 1000)
})
onBeforeUnmount(() => {
  clearInterval(ticker)
  store.unwatch()
})

function ago(iso) {
  if (!iso) return '—'
  const seconds = Math.max(0, Math.round((now.value - new Date(iso).getTime()) / 1000))
  if (seconds < 60) return `${seconds}s ago`
  return `${formatDuration(seconds)} ago`
}
const shortTime = (iso) => (iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—')
const shortClock = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—')
const fullTime = (iso) => (iso ? new Date(iso).toLocaleString() : '')
</script>

<style scoped>
.slow-query {
  overflow-wrap: anywhere;
  margin-top: 4px;
}
.slow-query code {
  font-size: inherit;
}

.identity {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 20px;
  color: rgba(var(--v-theme-on-surface), var(--v-medium-emphasis-opacity));
}
.identity strong {
  color: rgb(var(--v-theme-on-surface));
  font-weight: 500;
}

.tile {
  padding: 12px 14px 8px;
  overflow: hidden;
}
/* Peak over the history window: accent color, a step smaller than the value. */
.peak {
  color: rgba(var(--v-theme-on-surface), var(--v-medium-emphasis-opacity));
  white-space: nowrap;
}
.peak > span {
  color: rgb(var(--v-theme-primary-text));
}

/* One cloud integration: a left rule in its health color. */
.cloud {
  height: 100%;
  padding: 10px 12px;
  border: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
  border-left-width: 4px;
  border-radius: 4px;
}
.cloud--success { border-left-color: rgb(var(--v-theme-success)); }
.cloud--warning { border-left-color: rgb(var(--v-theme-warning)); }
.cloud--error { border-left-color: rgb(var(--v-theme-error)); }

.facts {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 4px 16px;
  margin: 0;
  font-size: 0.875rem;
}
.facts dt {
  color: rgba(var(--v-theme-on-surface), var(--v-medium-emphasis-opacity));
}
.facts dd {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
