<template>
  <div class="network-map">
    <!-- Header -->
    <div class="page-header">
      <div class="page-heading">
        <h1 class="page-title">Network Map</h1>
        <p class="page-subtitle">
          Links from each device's LLDP/CDP neighbor table.
          <span v-if="lastCollectedText">Last collected {{ lastCollectedText }}.</span>
        </p>
      </div>
      <v-chip size="small" variant="tonal" prepend-icon="mdi-router-wireless">
        {{ stats.devices || 0 }} devices
      </v-chip>
      <v-chip size="small" variant="tonal" prepend-icon="mdi-connection">
        {{ stats.links || 0 }} links
      </v-chip>
      <v-chip size="small" variant="tonal" prepend-icon="mdi-help-network-outline">
        {{ stats.ghosts || 0 }} not in inventory
      </v-chip>
      <v-tooltip location="bottom" text="Devices whose neighbor table was read successfully">
        <template #activator="{ props: tip }">
          <v-chip v-bind="tip" size="small" variant="tonal" prepend-icon="mdi-lan-check">
            {{ stats.collected || 0 }} / {{ stats.devices || 0 }} collected
          </v-chip>
        </template>
      </v-tooltip>
      <v-chip
        v-if="mismatchCount"
        size="small"
        color="warning"
        :variant="showMismatches ? 'flat' : 'tonal'"
        prepend-icon="mdi-alert-outline"
        :disabled="mismatchesDisabled"
        :aria-pressed="showMismatches"
        title="Mark the links on the map"
        @click="showMismatches = !showMismatches"
      >
        {{ mismatchCount }} VLAN mismatch{{ mismatchCount === 1 ? '' : 'es' }}
      </v-chip>
    </div>

    <!-- Toolbar -->
    <!-- One row at any width: fields shrink, then buttons lose their labels; when
         even that doesn't fit, search and an options toggle, the rest opening below. -->
    <v-card class="mb-3 flex-shrink-0">
      <v-card-text ref="toolbar" class="map-toolbar" :class="{ folded, tight: !folded && toolbarWidth < TIGHT_WIDTH }">
        <v-select
          v-show="showOptions"
          v-model="siteModel"
          :items="siteItems"
          label="Site"
          density="compact"
          variant="outlined"
          hide-details
          class="map-field map-field-site"
        />
        <v-autocomplete
          v-model="searchModel"
          :items="searchItems"
          item-title="title"
          item-value="value"
          label="Find a device"
          density="compact"
          variant="outlined"
          prepend-inner-icon="mdi-magnify"
          hide-details
          clearable
          class="map-field map-field-search"
        />
        <v-btn
          v-if="folded"
          class="map-options-toggle"
          :icon="optionsOpen ? 'mdi-chevron-up' : 'mdi-tune-variant'"
          variant="text"
          :title="optionsOpen ? 'Hide map options' : 'Map options'"
          :aria-label="optionsOpen ? 'Hide map options' : 'Map options'"
          :aria-expanded="optionsOpen"
          @click="optionsOpen = !optionsOpen"
        />
        <div v-show="showOptions" class="map-view-toggle">
          <v-btn-toggle
            v-model="mapViewModel"
            density="compact"
            variant="outlined"
            divided
            mandatory
            aria-label="Map view"
          >
            <v-btn value="2d" size="small">2D</v-btn>
            <v-tooltip location="bottom" text="The same map with VLAN and VXLAN layers stacked above it, several at once, and a path traced hop by hop">
              <template #activator="{ props: tip }">
                <v-btn v-bind="tip" value="3d" size="small">3D</v-btn>
              </template>
            </v-tooltip>
          </v-btn-toggle>
        </div>
        <template v-if="is3d">
          <v-autocomplete
            v-show="showOptions"
            v-model="layerVlansModel"
            :items="vlanItems"
            :item-props="layerItemProps"
            item-title="title"
            item-value="value"
            label="VLAN layers"
            :placeholder="`Up to ${MAX_VLAN_LAYERS}`"
            density="compact"
            variant="outlined"
            prepend-inner-icon="mdi-layers-outline"
            multiple
            hide-details
            clearable
            :no-data-text="vlans.length ? 'No matching VLAN' : 'No VLAN data yet (switches report it on a topology refresh)'"
            class="map-field map-field-layers"
          >
            <!-- One compact entry per tier, in the tier's color, so the toolbar stays one row. -->
            <template #selection="{ item, index }">
              <span class="layer-pick">
                <span class="layer-swatch" :style="{ background: LAYER_COLORS[index % LAYER_COLORS.length] }" />{{ item.value }}
              </span>
            </template>
          </v-autocomplete>
          <ActionButton
            v-show="showOptions"
            :variant="layerVxlan ? 'tonal' : 'text'"
            :aria-pressed="layerVxlan"
            :compact="compactActions"
            icon="mdi-tunnel-outline"
            label="VXLAN layer"
            @click="layerVxlan = !layerVxlan"
          />
        </template>
        <v-select
          v-if="!is3d"
          v-show="showOptions"
          v-model="overlayModel"
          :items="overlayItems"
          label="Overlay"
          density="compact"
          variant="outlined"
          hide-details
          class="map-field map-field-overlay"
        />
        <v-autocomplete
          v-if="!is3d"
          v-show="showOptions && overlay === 'vlan'"
          v-model="vlanModel"
          :items="vlanItems"
          item-title="title"
          item-value="value"
          label="VLAN"
          density="compact"
          variant="outlined"
          prepend-inner-icon="mdi-lan"
          hide-details
          clearable
          :no-data-text="vlans.length ? 'No matching VLAN' : 'No VLAN data yet (switches report it on a topology refresh)'"
          class="map-field map-field-vlan"
        />
        <v-autocomplete
          v-show="showOptions && vxlanShown"
          v-model="vniModel"
          :items="vniItems"
          item-title="title"
          item-value="value"
          label="VNI"
          placeholder="All tunnels"
          persistent-placeholder
          density="compact"
          variant="outlined"
          prepend-inner-icon="mdi-tunnel-outline"
          hide-details
          clearable
          :no-data-text="vxlan.vnis.length ? 'No matching VNI' : 'No VXLAN data yet (AOS-CX switches report it on a topology refresh)'"
          class="map-field map-field-vlan"
        />
        <v-spacer v-show="showOptions" />
        <ActionButton
          v-if="canEdit && !is3d && (topologyStore.layoutDirty || topologyStore.savingLayout)"
          v-show="showOptions"
          variant="tonal"
          :compact="compactActions"
          :loading="topologyStore.savingLayout"
          icon="mdi-content-save"
          label="Save layout"
          @click="saveLayout"
        />
        <ActionButton
          v-if="is3d"
          v-show="showOptions"
          variant="text"
          :compact="compactActions"
          :disabled="!graph.nodes.length"
          icon="mdi-map-marker-path"
          label="Trace path"
          @click="openRide(selected?.id)"
        />
        <div v-show="showOptions">
          <MapViewMenu
            v-model:view="mapSettings"
            v-model:discovered="topologyStore.includeDiscovered"
            v-model:mismatches="showMismatches"
            :is3d="is3d"
            :hidden="hidden"
            :discovered-disabled="!!topologyStore.site"
            :mismatch-count="mismatchCount"
            :mismatches-disabled="mismatchesDisabled"
            :can-arrange="canEdit && !is3d && graph.nodes.length > 0"
            :compact="compactActions"
            :can-draw="canEdit && graph.nodes.length > 0"
            @arrange="canvas?.relayout()"
            @add-cloud="openCloudDialog()"
          />
        </div>
        <ActionButton
          v-show="showOptions"
          variant="text"
          :compact="compactActions"
          icon="mdi-history"
          label="Changes"
          @click="openChanges"
        />
        <ActionButton
          v-if="canEdit"
          v-show="showOptions"
          color="primary"
          variant="flat"
          :compact="compactActions"
          :loading="topologyStore.collecting || starting"
          :title="progressText ? `Reading neighbors: ${progressText} devices` : 'Refresh topology'"
          icon="mdi-refresh"
          label="Refresh topology"
          @click="refreshTopology"
        >
          <template #loader>
            <v-progress-circular indeterminate size="16" width="2" />
            <span v-if="!compactActions && progressText" class="ml-2">{{ progressText }}</span>
          </template>
        </ActionButton>
      </v-card-text>
    </v-card>

    <!-- Map -->
    <v-card class="map-card">
      <v-progress-linear v-if="topologyStore.loading" indeterminate color="primary" absolute />

      <div v-if="!topologyStore.loading && !graph.nodes.length" class="empty-state">
        <v-icon size="56" class="mb-3 text-medium-emphasis">mdi-graph-outline</v-icon>
        <div class="text-h6">Nothing to map yet</div>
        <div class="text-body-2 text-medium-emphasis">
          Add devices, or run Discovery, then refresh the topology.
        </div>
      </div>

      <template v-else>
        <v-alert
          v-if="showNoLinksHint"
          type="info"
          variant="tonal"
          density="compact"
          class="map-hint"
        >
          No links yet. Neighbors come from each device's LLDP/CDP table, read with the
          device's linked credential, or from Mist or Central for a cloud-managed device
          the credential doesn't reach<span v-if="canEdit">: use <strong>Refresh topology</strong></span>.
          Devices with no neighbor source show a
          <v-icon size="14">mdi-lan-pending</v-icon> marker.
        </v-alert>
        <div v-if="is3d && (layerVlans.length || layerVxlan) && !showNoLinksHint" class="map-legend">
          <button
            type="button"
            class="legend-toggle text-subtitle-2"
            :aria-expanded="legendOpen"
            :title="legendOpen ? 'Minimize the key' : 'Show the key'"
            @click="toggleLegend"
          >
            <v-icon size="16" class="mr-1">{{ legendOpen ? 'mdi-chevron-up' : 'mdi-chevron-down' }}</v-icon>
            Layers
          </button>
          <template v-if="legendOpen">
            <div
              v-for="layer in layerLegend"
              :key="layer.vlan"
              class="text-caption"
              :title="layer.entry ? `${vlanTitle(layer.entry)}: ${vlanSummaryText(layer.entry)}` : ''"
            >
              <span class="layer-swatch" :style="{ background: layer.color }" />
              <strong>VLAN {{ layer.vlan }}</strong>
              <span class="text-medium-emphasis"> · {{ layerLine(layer.entry) }}</span>
            </div>
            <div v-if="layerVlans.length" class="d-flex flex-wrap ga-3 mt-1 text-caption text-medium-emphasis">
              <span><v-icon size="12" color="primary">mdi-rhombus</v-icon> routed</span>
              <span><v-icon size="12" color="warning">mdi-circle-outline</v-icon> no path to a gateway</span>
              <span><span class="swatch swatch-pruned" /> not allowed one side</span>
              <span><v-icon size="12">mdi-tunnel-outline</v-icon> VXLAN extension</span>
              <span><v-icon size="12">mdi-circle-double</v-icon> halo: hosts on it (wider = more)</span>
              <span><v-icon size="12">mdi-circle-outline</v-icon> hollow: transit only</span>
              <span><v-icon size="12" color="primary">mdi-square-outline</v-icon> managed on it</span>
              <span><v-icon size="12" color="info">mdi-circle-small</v-icon> watched device</span>
              <span v-if="hasStpBlocks"><span class="swatch swatch-stp" /> spanning tree blocks it (ring at the blocked end)</span>
            </div>
            <div v-if="layerVxlan" class="text-caption text-truncate mt-1">
              <strong>VXLAN</strong>
              <span class="text-medium-emphasis">
                · {{ selectedVni !== null ? (selectedVniEntry ? `${vniTitle(selectedVniEntry)}, ${vniSummaryText(selectedVniEntry)}` : `No VTEP on this map has VNI ${selectedVni}.`) : fabricSummaryText(vxlan) }}
              </span>
            </div>
            <div v-if="layerVlans.length" class="text-caption text-medium-emphasis">
              A device without VLAN data has no pad; an AP or host takes its VLANs from its switch port (fainter pad).
            </div>
          </template>
        </div>
        <div v-else-if="!is3d && overlay === 'vlan' && selectedVlan !== null && !showNoLinksHint" class="map-legend">
          <button
            type="button"
            class="legend-toggle text-subtitle-2"
            :aria-expanded="legendOpen"
            :title="legendOpen ? 'Minimize the key' : 'Show the key'"
            @click="toggleLegend"
          >
            <v-icon size="16" class="mr-1">{{ legendOpen ? 'mdi-chevron-up' : 'mdi-chevron-down' }}</v-icon>
            {{ selectedVlanEntry ? vlanTitle(selectedVlanEntry) : `VLAN ${selectedVlan}` }}
            <v-chip v-if="selectedVlanEntry?.names.length > 1" size="x-small" color="warning" variant="tonal" class="ml-1">
              names differ
            </v-chip>
          </button>
          <template v-if="legendOpen">
            <div class="text-caption text-medium-emphasis">
              {{ selectedVlanEntry ? vlanSummaryText(selectedVlanEntry) : 'No device on this map carries it.' }}
            </div>
            <div v-if="selectedVlanEntry?.edge" class="text-caption text-medium-emphasis">
              <v-icon size="14">mdi-ethernet</v-icon> {{ vlanEdgeSummaryText(selectedVlanEntry) }}
            </div>
            <div class="d-flex flex-wrap ga-3 mt-1 text-caption">
              <span><span class="swatch swatch-carried" /> carried</span>
              <span><span class="swatch swatch-pruned" /> not allowed on one side</span>
              <span><span class="swatch swatch-unknown" /> no VLAN data</span>
              <span><v-icon size="14" color="primary">mdi-router</v-icon> routed here</span>
              <span><span class="swatch swatch-transit" /> transit only</span>
              <span><v-icon size="14" color="primary">mdi-cog-outline</v-icon> managed on it</span>
              <span v-if="hasStpBlocks"><span class="swatch swatch-stp" /> spanning tree blocks it</span>
            </div>
            <div v-if="selectedVlanEntry?.vnis?.length" class="text-caption mt-1">
              <v-icon size="14">mdi-tunnel-outline</v-icon>
              Extended over VXLAN (VNI {{ selectedVlanEntry.vnis.join(', ') }}):
              <a href="#" @click.prevent="showVni(selectedVlanEntry.vnis[0])">show tunnels</a>
            </div>
          </template>
        </div>
        <div v-else-if="vxlanShown && !showNoLinksHint" class="map-legend">
          <button
            type="button"
            class="legend-toggle text-subtitle-2"
            :aria-expanded="legendOpen"
            :title="legendOpen ? 'Minimize the key' : 'Show the key'"
            @click="toggleLegend"
          >
            <v-icon size="16" class="mr-1">{{ legendOpen ? 'mdi-chevron-up' : 'mdi-chevron-down' }}</v-icon>
            {{ selectedVni !== null ? (selectedVniEntry ? vniTitle(selectedVniEntry) : `VNI ${selectedVni}`) : 'VXLAN tunnels' }}
            <v-chip v-if="selectedVniEntry?.vlanDiffers" size="x-small" color="warning" variant="tonal" class="ml-1">
              VLANs differ
            </v-chip>
          </button>
          <template v-if="legendOpen">
            <div class="text-caption text-medium-emphasis">
              {{ selectedVni !== null ? (selectedVniEntry ? vniSummaryText(selectedVniEntry) : 'No VTEP on this map has it.') : fabricSummaryText(vxlan) }}
            </div>
            <div class="d-flex flex-wrap ga-3 mt-1 text-caption">
              <span><span class="swatch swatch-tunnel" /> carried</span>
              <span><span class="swatch swatch-tunnel swatch-tunnel-one-sided" /> one side only</span>
              <span><span class="swatch swatch-tunnel swatch-tunnel-down" /> down</span>
              <span><span class="swatch swatch-unknown" /> far end not read</span>
            </div>
            <div v-for="u in legendUnresolved" :key="`${u.node}-${u.remoteIp}`" class="text-caption text-warning">
              {{ nodeName(u.node) }} has a peer at {{ u.remoteIp }} that matches no device
            </div>
          </template>
        </div>
        <div v-else-if="(is3d || overlay === 'vlan') && showMismatches && !showNoLinksHint" class="map-legend">
          <div class="text-subtitle-2">VLAN mismatches</div>
          <div class="text-caption text-medium-emphasis">
            {{ mismatchCount ? `${mismatchCount} link${mismatchCount === 1 ? '' : 's'} marked. Click one for details.` : 'No mismatches on links with VLAN data at both ends.' }}
          </div>
        </div>
        <TopologyCanvas3D
          v-if="is3d"
          ref="canvas"
          :graph="shownGraph"
          :saved-positions="layoutPositions"
          :selected-id="selected?.id || null"
          :vlans="layerVlans"
          :show-mismatches="showMismatches"
          :vxlan="layerVxlan"
          :vni="selectedVni"
          :vxlan-roles="vxlanRoles"
          :ride="rideOpen ? ridePath : null"
          :ride-index="rideIndex"
          :ride-speed="rideSpeed"
          @node-click="selectNode"
          @edge-click="selectEdge"
          @pane-click="selected = null"
          @ride-arrived="onRideArrived"
          @leave="mapView = '2d'"
        />
        <TopologyCanvas
          v-else
          ref="canvas"
          :graph="shownGraph"
          :saved-positions="layoutPositions"
          :draggable="canEdit"
          :selected-id="selected?.id || null"
          :vlan="overlay === 'vlan' ? selectedVlan : null"
          :vlan-roles="vlanRoles"
          :show-mismatches="showMismatches"
          :vxlan="overlay === 'vxlan'"
          :vni="selectedVni"
          :vxlan-roles="vxlanRoles"
          :cards="mapSettings.cards"
          :port-labels="mapSettings.portLabels"
          :minimap="mapSettings.minimap"
          :dim-online="mapSettings.dimOnline"
          @node-click="selectNode"
          @edge-click="selectEdge"
          @pane-click="selected = null"
          @moved="onMoved"
        />
        <MapRideBar
          v-if="is3d && rideOpen"
          v-model:from="rideFrom"
          v-model:to="rideTo"
          v-model:index="rideIndex"
          v-model:playing="ridePlaying"
          v-model:speed="rideSpeed"
          v-model:within="rideWithin"
          :layers="layerVlans"
          :items="rideItems"
          :path="ridePath"
          :hint="rideHint"
          :from-name="rideFrom ? endpointName(rideFrom) : ''"
          @hosts="rememberHosts"
          @close="closeRide"
        />
      </template>
    </v-card>

    <!-- Details panel -->
    <v-navigation-drawer
      :model-value="panelOpen"
      location="right"
      :width="xs ? viewportWidth : 380"
      temporary
      @update:model-value="(open) => { if (!open) closePanel() }"
    >
      <!-- Device -->
      <template v-if="panel === 'node' && selected?.kind === 'device'">
        <v-list-item class="py-3" :title="selected.data.name" :subtitle="deviceSubtitle(selected.data)">
          <template #prepend>
            <v-icon :color="typeInfo(selected.data.type).color">{{ typeInfo(selected.data.type).icon }}</v-icon>
          </template>
          <template #append>
            <v-btn icon="mdi-close" variant="text" size="small" @click="closePanel" />
          </template>
        </v-list-item>
        <v-divider />
        <v-list density="compact">
          <v-list-item :title="selectedStatus.label" subtitle="Status">
            <template #prepend><v-icon :color="selectedStatus.color" class="opacity-100">{{ selectedStatus.icon }}</v-icon></template>
          </v-list-item>
          <v-list-item prepend-icon="mdi-ip-network" :title="selected.data.ipAddress || '—'" subtitle="IP address" />
          <v-list-item prepend-icon="mdi-map-marker" :title="selected.data.location || '—'" subtitle="Location" />
          <v-list-item prepend-icon="mdi-lan-check" :title="neighborStatusText(selected.data.topology)" subtitle="Neighbor data">
            <template v-if="selected.data.topology?.collectedAt" #append>
              <span class="text-caption text-medium-emphasis">{{ formatTime(selected.data.topology.collectedAt) }}</span>
            </template>
          </v-list-item>
          <v-list-item prepend-icon="mdi-lan" subtitle="VLANs" class="wrap-title">
            <template #title>{{ nodeVlanText(selected.data.vlans) }}</template>
            <div v-if="selected.data.vlans?.routed?.length" class="text-caption text-medium-emphasis">
              Routed: {{ selected.data.vlans.routed.map((r) => r.ip ? `${r.vlan} (${r.ip})` : r.vlan).join(', ') }}
            </div>
            <div v-if="selected.data.vlans?.error" class="text-caption text-warning">
              Last VLAN read failed: {{ selected.data.vlans.error }}
            </div>
            <template v-if="selected.data.vlans?.inferred">
              <div class="text-caption text-medium-emphasis">{{ inferredFromText(selected.data.vlans) }}: what the port passes, not read from the device.</div>
              <div v-if="selected.data.vlans.inferred.management" class="text-caption">{{ managementText(selected.data.vlans) }}</div>
            </template>
          </v-list-item>
          <v-list-item v-if="selected.data.wan" prepend-icon="mdi-exit-to-app" subtitle="Way out" class="wrap-title">
            <template #title>{{ wanTitle(selected.data.wan) }}</template>
            <div v-for="u in selected.data.wan.uplinks" :key="u.name" class="text-caption" :class="u.up === false ? 'text-error' : 'text-medium-emphasis'">
              {{ beyondLabel(u) }}{{ u.up ? ' · up' : '' }}
            </div>
            <div v-for="r in selected.data.wan.routes" :key="`${r.vrf}-${r.nextHop}`" class="text-caption text-medium-emphasis">
              Default route {{ defaultRouteText(r) }}
            </div>
            <div v-if="selected.data.wan.publicIp" class="text-caption text-medium-emphasis">Public address: {{ selected.data.wan.publicIp }}</div>
            <div v-if="selected.data.wan.source" class="text-caption text-medium-emphasis">
              Via {{ selected.data.wan.source }}{{ selected.data.wan.collectedAt ? `, ${formatTime(selected.data.wan.collectedAt)}` : '' }}
            </div>
            <div v-if="selected.data.wan.error" class="text-caption text-warning">Last read failed: {{ selected.data.wan.error }}</div>
          </v-list-item>
          <v-list-item v-if="selectedHostEdge.length || selected.data.vlans?.edgeSources" prepend-icon="mdi-ethernet" subtitle="At the edge" class="wrap-title">
            <template #title>{{ selectedHostEdge.length ? 'Hosts by VLAN' : edgeEmptyText(selected) }}</template>
            <div v-for="e in selectedHostEdge" :key="e.vlan" class="text-caption">
              <router-link :to="`/devices/${selected.data.deviceId}?tab=ports&vlan=${e.vlan}`">VLAN {{ e.vlan }}</router-link>
              <span class="text-medium-emphasis"> · {{ edgeCountText(e) || 'transit only' }}</span>
              <div v-if="e.watched.length" class="text-medium-emphasis">
                Watched: {{ e.watched.map((w) => `${w.name} (${w.port})`).join(', ') }}
              </div>
            </div>
            <div v-if="!selected.data.vlans?.edgeSources?.clients" class="text-caption text-medium-emphasis">
              No wired-client read for this device: port counts only.
            </div>
          </v-list-item>
          <v-list-item v-if="selected.data.vxlan" prepend-icon="mdi-tunnel-outline" subtitle="VXLAN" class="wrap-title">
            <template #title>{{ nodeVxlanText(selected.data.vxlan) }}</template>
            <div v-if="selected.data.vxlan.vnis.length" class="text-caption text-medium-emphasis">
              VNIs: {{ selected.data.vxlan.vnis.map(vniMapText).join(', ') }}
            </div>
            <div v-if="selected.data.vxlan.error" class="text-caption text-warning">
              Last VXLAN read failed: {{ selected.data.vxlan.error }}
            </div>
          </v-list-item>
        </v-list>
        <template v-if="selectedTunnels.length">
          <v-divider />
          <div class="px-4 pt-3 text-subtitle-2">VXLAN tunnels</div>
          <v-list density="compact">
            <v-list-item
              v-for="t in selectedTunnels"
              :key="t.id"
              :title="t.otherName"
              :subtitle="`${tunnelLabel(t.tunnel, null)} · ${TunnelStatusInfo[t.tunnel.status].label}`"
              @click="openTunnel(t.tunnel)"
            >
              <template #prepend>
                <v-icon size="18" :color="TunnelStatusInfo[t.tunnel.status].color">mdi-tunnel-outline</v-icon>
              </template>
            </v-list-item>
          </v-list>
        </template>
        <v-divider />
        <div class="px-4 pt-3 text-subtitle-2">Links</div>
        <v-list density="compact">
          <v-list-item
            v-for="link in selectedLinks"
            :key="link.id"
            :title="link.otherName"
            :subtitle="`${link.localPort || '?'} ↔ ${link.remotePort || '?'}`"
            @click="focus(link.otherId)"
          >
            <template #append>
              <v-icon v-if="link.ghost" size="16" class="text-medium-emphasis">mdi-help-network-outline</v-icon>
            </template>
          </v-list-item>
          <v-list-item v-if="!selectedLinks.length" title="No links" class="text-medium-emphasis" />
        </v-list>
        <template v-if="selectedChanges.length">
          <v-divider />
          <div class="px-4 pt-3 text-subtitle-2">Recent changes</div>
          <v-list density="compact">
            <v-list-item
              v-for="change in selectedChanges"
              :key="change.id"
              :title="changeTitle(change)"
              :subtitle="formatTime(change.occurredAt)"
            >
              <template #prepend>
                <v-icon :color="changeColor(change.type)" size="18">{{ changeIcon(change.type) }}</v-icon>
              </template>
            </v-list-item>
          </v-list>
        </template>
        <div class="d-flex flex-wrap ga-2 pa-4">
          <v-btn variant="tonal" prepend-icon="mdi-open-in-app" :to="`/devices/${selected.data.deviceId}`">
            Open device
          </v-btn>
          <v-btn
            v-if="hasLive(selected.data)"
            variant="text"
            prepend-icon="mdi-pulse"
            :to="`/devices/${selected.data.deviceId}?tab=live`"
          >
            Live
          </v-btn>
          <v-btn v-if="is3d" variant="text" prepend-icon="mdi-map-marker-path" @click="openRide(selected.id)">
            Trace path from here
          </v-btn>
          <v-btn v-if="canEdit" variant="text" prepend-icon="mdi-cloud-plus-outline" @click="openCloudDialog(selected.id)">
            Add a cloud
          </v-btn>
        </div>
      </template>

      <!-- Link -->
      <template v-else-if="panel === 'edge' && selectedEdge">
        <v-list-item class="py-3" :title="edgeTitle(selectedEdge)" subtitle="Link">
          <template #prepend>
            <v-icon>mdi-connection</v-icon>
          </template>
          <template #append>
            <v-btn icon="mdi-close" variant="text" size="small" @click="closePanel" />
          </template>
        </v-list-item>
        <v-divider />
        <v-list density="compact">
          <v-list-item
            v-for="end in edgeEnds(selectedEdge)"
            :key="end.id"
            :title="end.name"
            :subtitle="`Port ${end.port || '?'}${end.known ? '' : ' · no VLAN data'}`"
            @click="focus(end.id)"
          >
            <template #prepend>
              <v-icon size="18">{{ end.ghost ? 'mdi-help-network-outline' : 'mdi-lan' }}</v-icon>
            </template>
          </v-list-item>
        </v-list>
        <v-divider />
        <div class="pa-4 text-body-2 d-flex flex-column ga-2">
          <div v-if="selectedEdge.stp?.blocked?.length">
            <div class="text-subtitle-2 text-warning">Blocked by spanning tree</div>
            <div v-for="b in selectedEdge.stp.blocked" :key="b.node">{{ stpBlockText(b, nodesById) }}</div>
            <div class="text-caption text-medium-emphasis">As of the last Port Identity read. Trace path doesn't use this link while it's blocked.</div>
          </div>
          <div v-for="v in panelVlans" :key="v">
            <strong>VLAN {{ v }}:</strong> {{ edgeStatusText(edgeVlanStatus(selectedEdge, v, nodesById)) }}
          </div>
          <template v-if="selectedEdge.vlans && edgeEnds(selectedEdge).some((e) => e.known)">
            <div>
              <div class="text-subtitle-2">Carried</div>
              {{ selectedEdge.vlans.carried.length ? vlanRangeText(selectedEdge.vlans.carried) : 'None' }}
            </div>
            <div v-if="selectedEdge.vlans.pruned.length">
              <div class="text-subtitle-2 text-warning">Not allowed on one side</div>
              <div v-for="p in selectedEdge.vlans.pruned" :key="p.vlan">
                VLAN {{ p.vlan }}: both switches have it, but {{ endName(selectedEdge, p.side) }} port
                {{ endPort(selectedEdge, p.side) || '?' }} doesn't pass it
              </div>
            </div>
            <div v-if="selectedEdge.vlans.native">
              <div class="text-subtitle-2 text-warning">Untagged VLAN differs</div>
              <div v-for="end in edgeEnds(selectedEdge)" :key="end.id">
                {{ end.name }} {{ end.port }}: {{ nativeText(selectedEdge.vlans.native[end.id]) }}
              </div>
            </div>
            <div v-if="edgeEnds(selectedEdge).some((e) => !e.known)" class="text-caption text-medium-emphasis">
              One end has no VLAN data, so only what both ends report is compared.
            </div>
          </template>
          <div v-else class="text-medium-emphasis">
            No VLAN data for either end. AOS-CX switches over REST, Mist switches, and switches
            read through Central report it on a topology refresh.
          </div>
        </div>
      </template>

      <!-- VXLAN tunnel -->
      <template v-else-if="panel === 'tunnel' && selectedTunnel">
        <v-list-item class="py-3" :title="tunnelTitle(selectedTunnel)" subtitle="VXLAN tunnel">
          <template #prepend>
            <v-icon :color="TunnelStatusInfo[selectedTunnel.status].color">mdi-tunnel-outline</v-icon>
          </template>
          <template #append>
            <v-btn icon="mdi-close" variant="text" size="small" @click="closePanel" />
          </template>
        </v-list-item>
        <v-divider />
        <v-list density="compact">
          <v-list-item
            v-for="end in tunnelEnds(selectedTunnel)"
            :key="end.id"
            :title="end.name"
            :subtitle="end.text"
            class="wrap-title"
            @click="focus(end.id)"
          >
            <template #prepend>
              <v-icon size="18">mdi-lan</v-icon>
            </template>
          </v-list-item>
        </v-list>
        <v-divider />
        <div class="pa-4 text-body-2 d-flex flex-column ga-2">
          <div class="text-subtitle-2">VNIs</div>
          <div v-for="vni in selectedTunnel.vnis" :key="vni">
            <strong>{{ vni }}</strong>
            <span class="text-medium-emphasis"> ({{ tunnelVniVlans(selectedTunnel, vni) }})</span>:
            <span :class="statusTextClass(selectedTunnel.vniStatus[vni])">{{ TunnelStatusInfo[selectedTunnel.vniStatus[vni]].text }}</span>
          </div>
          <div v-if="!selectedTunnel.vnis.length" class="text-medium-emphasis">
            No VNI is flooded over it{{ selectedTunnel.status === 'one-sided' ? ', and only one VTEP lists the other' : '' }}.
          </div>
        </div>
      </template>

      <!-- Neighbor not in inventory -->
      <template v-else-if="panel === 'node' && selected?.kind === 'ghost'">
        <v-list-item class="py-3" :title="selected.data.name" subtitle="Not in inventory">
          <template #prepend>
            <v-icon>mdi-help-network-outline</v-icon>
          </template>
          <template #append>
            <v-btn icon="mdi-close" variant="text" size="small" @click="closePanel" />
          </template>
        </v-list-item>
        <v-divider />
        <v-list density="compact">
          <v-list-item v-if="selected.data.sysDesc" prepend-icon="mdi-information-outline" :title="selected.data.sysDesc" subtitle="Description" class="wrap-title" />
          <v-list-item prepend-icon="mdi-ip-network" :title="selected.data.mgmtIp || '—'" subtitle="Management IP" />
          <v-list-item prepend-icon="mdi-lan" :title="selected.data.macAddress || selected.data.chassisId" subtitle="MAC / chassis ID" />
        </v-list>
        <div v-if="selected.data.capabilities?.length" class="px-4 pb-2 d-flex flex-wrap ga-1">
          <v-chip v-for="cap in selected.data.capabilities" :key="cap" size="small" variant="tonal">{{ cap }}</v-chip>
        </div>
        <v-divider />
        <div class="px-4 pt-3 text-subtitle-2">Seen by</div>
        <v-list density="compact">
          <v-list-item
            v-for="link in selectedLinks"
            :key="link.id"
            :title="link.otherName"
            :subtitle="`${link.remotePort || '?'} ↔ ${link.localPort || '?'}`"
            @click="focus(link.otherId)"
          />
        </v-list>
        <v-divider />
        <div class="pa-4">
          <template v-if="selected.data.discovered">
            <div class="text-body-2 mb-3">
              Discovery saw this host at {{ selected.data.discovered.ipAddress }}
              <span v-if="selected.data.discovered.vendor">({{ selected.data.discovered.vendor }})</span>.
            </div>
            <v-btn v-if="canEdit" color="primary" variant="flat" prepend-icon="mdi-import" @click="openImport(selected)">
              Import into inventory
            </v-btn>
          </template>
          <div v-else class="text-body-2 text-medium-emphasis">
            Not seen by Discovery. Run a scan of its subnet to import it, or add it on the Devices page.
          </div>
          <v-btn v-if="canEdit" class="mt-3" variant="text" prepend-icon="mdi-cloud-plus-outline" @click="openCloudDialog(selected.id)">
            Add a cloud
          </v-btn>
        </div>
      </template>

      <!-- Cloud beyond the gateways, or a line to one -->
      <MapCloudPanel
        v-else-if="(panel === 'node' && ['cloud', 'hop'].includes(selected?.kind)) || (panel === 'beyond' && selectedLine)"
        :cloud="selectedLine ? nodesById.get(selectedLine.source) : selected"
        :line="selectedLine"
        :lines="selectedCloudLines"
        :nodes-by-id="nodesById"
        :can-edit="canEdit"
        :format-time="formatTime"
        @close="closePanel"
        @focus="focus"
        @edit="(cloud) => openCloudDialog(null, cloud)"
      />

      <!-- Subnet group -->
      <template v-else-if="panel === 'node' && selected?.kind === 'subnet'">
        <v-list-item class="py-3" :title="selected.data.name" :subtitle="`${selected.data.count} unmanaged hosts from Discovery`">
          <template #prepend>
            <v-icon>mdi-ip-network-outline</v-icon>
          </template>
          <template #append>
            <v-btn icon="mdi-close" variant="text" size="small" @click="closePanel" />
          </template>
        </v-list-item>
        <v-divider />
        <v-list density="compact">
          <v-list-item
            v-for="host in selected.data.hosts"
            :key="host.id"
            :title="host.hostname || host.ipAddress"
            :subtitle="[host.ipAddress, host.vendor].filter(Boolean).join(' · ')"
          />
        </v-list>
        <div class="pa-4">
          <v-btn variant="tonal" prepend-icon="mdi-radar" to="/devices/discovery">Open Discovery</v-btn>
        </div>
      </template>

      <!-- Change history -->
      <template v-else-if="panel === 'changes'">
        <v-list-item class="py-3" title="Topology changes" subtitle="Links that appeared, went away, or changed">
          <template #append>
            <v-btn icon="mdi-close" variant="text" size="small" @click="closePanel" />
          </template>
        </v-list-item>
        <div class="px-4 pb-2">
          <v-btn-toggle v-model="changesWindow" density="compact" variant="outlined" mandatory divided>
            <v-btn :value="24">24 h</v-btn>
            <v-btn :value="24 * 7">7 days</v-btn>
            <v-btn :value="24 * 30">30 days</v-btn>
          </v-btn-toggle>
        </div>
        <v-divider />
        <v-progress-linear v-if="topologyStore.changesLoading" indeterminate color="primary" />
        <v-list density="compact">
          <v-list-item
            v-for="change in topologyStore.changes"
            :key="change.id"
            :title="`${change.device?.name || 'Device'} ${change.localPort || ''}`"
            :subtitle="`${changeTitle(change)} · ${formatTime(change.occurredAt)}`"
            @click="focus(`device:${change.deviceId}`)"
          >
            <template #prepend>
              <v-icon :color="changeColor(change.type)" size="18">{{ changeIcon(change.type) }}</v-icon>
            </template>
          </v-list-item>
          <v-list-item
            v-if="!topologyStore.changesLoading && !topologyStore.changes.length"
            title="No changes in this window"
            class="text-medium-emphasis"
          />
        </v-list>
      </template>
    </v-navigation-drawer>

    <MapCloudDialog
      v-model="cloudDialog"
      :cloud="cloudEdited"
      :from="cloudFrom"
      :items="cloudItems"
      @saved="onCloudSaved"
      @deleted="closePanel"
    />

    <ImportDiscoveredDialog
      v-model="showImport"
      :target="importTarget"
      :defaults="importDefaults"
      @imported="onImported"
      @error="(message) => notifications.showError(message)"
    />
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount, nextTick, defineAsyncComponent } from 'vue'
import { useDisplay } from 'vuetify'
import { useTopologyStore } from '@/stores/topology'
import topologyService from '@/services/topology.service'
import { useAuthStore } from '@/stores/auth'
import { useNotificationsStore } from '@/stores/notifications'
import { useWebSocket } from '@/composables/useWebSocket'
import { DeviceTypeInfo, DeviceStatusInfo, effectiveStatus } from '@/models/Device'
import { MAP_PREFERENCE_PREFIX, readMapView, writeMapView, visibleGraph, hiddenSummary } from '@/models/topology-view'
import { VendorInfo, liveStateMode } from '@/models/vendors'
import {
  edgeVlanStatus, edgeMismatch, vlanNodeRoles, vlanTitle, vlanSummaryText, vlanRangeText, nativeText, vlanEdgeAt, edgeCountText, vlanEdgeSummaryText, inferredFromText, managementText } from '@/models/topology-vlans'
import {
  TunnelStatusInfo, vxlanNodeRoles, vniTitle, vniSummaryText, fabricSummaryText, tunnelLabel, nodeVxlanText, vniMapText
} from '@/models/topology-vxlan'
import { useRoute, useRouter } from 'vue-router'
import TopologyCanvas from '@/components/topology/TopologyCanvas.vue'
import MapViewMenu from '@/components/topology/MapViewMenu.vue'
import MapCloudPanel from '@/components/topology/MapCloudPanel.vue'
import MapCloudDialog from '@/components/topology/MapCloudDialog.vue'
import MapRideBar from '@/components/topology/MapRideBar.vue'
import { stpBlockText } from '@/models/topology-stp'
import { beyondLabel, defaultRouteText } from '@/models/topology-beyond'
import { traceEndpoints } from '@/models/topology-endpoints'
import { MAX_VLAN_LAYERS, LAYER_COLORS } from '@/utils/topology3d'
import { comparePorts } from '@/utils/port-order'
import ImportDiscoveredDialog from '@/components/discovery/ImportDiscoveredDialog.vue'
import ActionButton from '@/components/common/ActionButton.vue'

const topologyStore = useTopologyStore()
const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()
const notifications = useNotificationsStore()
// Holds the shared socket open: topology progress and ping status arrive on it.
useWebSocket()

// The 3D view (three.js) is its own chunk, fetched only when picked.
const TopologyCanvas3D = defineAsyncComponent(() => import('@/components/topology/TopologyCanvas3D.vue'))

const canvas = ref(null)
const selected = ref(null)
const panel = ref(null) // 'node' | 'edge' | 'tunnel' | 'beyond' | 'changes' | null
const panelOpen = computed(() => !!panel.value)
const starting = ref(false)
const pendingPositions = ref(null)
const changesWindow = ref(24 * 7)
const selectedChanges = ref([])
const searchModel = ref(null)
const selectedEdge = ref(null)
const showMismatches = ref(false)
const selectedTunnel = ref(null)
const selectedLine = ref(null) // a line to a cloud
const initialVlan = parseInt(route.query.vlan, 10)
const selectedVlan = ref(initialVlan >= 1 && initialVlan <= 4094 ? initialVlan : null)
const initialVni = parseInt(route.query.vni, 10)
const selectedVni = ref(initialVni >= 1 && initialVni <= 16777215 ? initialVni : null)
// The overlay (vlan | vxlan) is in the URL with its value; ?vlan= alone, as
// older links have it, means the VLAN overlay.
const overlay = ref(route.query.overlay === 'vxlan' ? 'vxlan' : 'vlan')
// 2D (the map) or the 3D view, also in the URL (?view=3d).
const mapView = ref(route.query.view === '3d' ? '3d' : '2d')
const is3d = computed(() => mapView.value === '3d')
const mapViewModel = computed({
  get: () => mapView.value,
  set: (value) => { mapView.value = value === '3d' ? '3d' : '2d' }
})

// 3D layers: any number of VLAN tiers and the VXLAN plane at once (2D shows
// one overlay). In the URL as ?vlans=10,20&overlay=vxlan; an old ?vlan= seeds them.
const initialLayers = String(route.query.vlans || '')
  .split(',').map((v) => parseInt(v, 10)).filter((v) => v >= 1 && v <= 4094)
const layerVlans = ref((initialLayers.length ? initialLayers : selectedVlan.value !== null && overlay.value === 'vlan' ? [selectedVlan.value] : []).slice(0, MAX_VLAN_LAYERS))
const layerVxlan = ref(overlay.value === 'vxlan')
const layerVlansModel = computed({
  get: () => layerVlans.value,
  set: (value) => { layerVlans.value = [...new Set(value || [])].slice(0, MAX_VLAN_LAYERS) }
})
const layerItemProps = (item) => ({
  disabled: layerVlans.value.length >= MAX_VLAN_LAYERS && !layerVlans.value.includes(item.value)
})
// The selected device's edge: for the VLANs shown (2D overlay or 3D tiers),
// else its busiest VLANs.
const selectedHostEdge = computed(() => {
  const node = selected.value
  if (!node?.data?.vlans?.edgeSources) return []
  if (panelVlans.value.length) return panelVlans.value.map((v) => vlanEdgeAt(node, v))
  return (node.data.vlans.edge || [])
    .filter((e) => e.ports || e.clients || e.watched.length)
    .sort((a, b) => b.clients - a.clients || b.ports - a.ports)
    .slice(0, 8)
})
const edgeEmptyText = (node) => (node.data.vlans?.edgeSources?.ports || node.data.vlans?.edgeSources?.clients
  ? 'No access port or client seen'
  : 'No port data')
const vxlanShown = computed(() => (is3d.value ? layerVxlan.value : overlay.value === 'vxlan'))
// The VLANs the link panel reports on: the 2D overlay's, or every 3D tier.
const panelVlans = computed(() => {
  if (is3d.value) return layerVlans.value
  return overlay.value === 'vlan' && selectedVlan.value !== null ? [selectedVlan.value] : []
})

const showImport = ref(false)
const importTarget = ref(null)
const importDefaults = ref({})

const canEdit = computed(() => ['admin', 'operator'].includes(authStore.userRole))

// Phones: a full-width details panel.
const { xs, width: viewportWidth } = useDisplay()
const optionsOpen = ref(false)

// The toolbar fits its own width (not the window's: the menu drawer takes some).
// Below FOLD_WIDTH not even icon buttons fit beside the fields.
const LABELS_WIDTH = 1300
// Below this the fields drop their leading icons, to keep their text readable.
const TIGHT_WIDTH = 960
const FOLD_WIDTH = { '2d': 720, '3d': 800 }
const toolbar = ref(null)
const measuredWidth = ref(null)
const toolbarWidth = computed(() => measuredWidth.value ?? viewportWidth.value)
const folded = computed(() => toolbarWidth.value < FOLD_WIDTH[mapView.value])
const compactActions = computed(() => toolbarWidth.value < LABELS_WIDTH)
const showOptions = computed(() => !folded.value || optionsOpen.value)
let toolbarObserver = null
onMounted(() => {
  const el = toolbar.value?.$el
  if (!el || typeof ResizeObserver === 'undefined') return
  toolbarObserver = new ResizeObserver(() => { measuredWidth.value = el.offsetWidth || null })
  toolbarObserver.observe(el)
})
onBeforeUnmount(() => toolbarObserver?.disconnect())
// The legend minimizes to its title line. Until the user picks, it starts
// minimized on a phone and open elsewhere; the choice is kept per browser.
const LEGEND_KEY = `${MAP_PREFERENCE_PREFIX}Legend`
const legendChoice = ref(readLegendChoice())
const legendOpen = computed(() => (legendChoice.value ? legendChoice.value === 'open' : !xs.value))

function readLegendChoice() {
  try {
    const saved = localStorage.getItem(LEGEND_KEY)
    return ['open', 'minimized'].includes(saved) ? saved : null
  } catch {
    return null
  }
}

function toggleLegend() {
  legendChoice.value = legendOpen.value ? 'minimized' : 'open'
  try {
    localStorage.setItem(LEGEND_KEY, legendChoice.value)
  } catch {
    // Storage blocked: the choice lasts until the page is left
  }
}

const graph = computed(() => topologyStore.graph)
// Some link on the map has a port spanning tree blocks (legends add a swatch).
const hasStpBlocks = computed(() => (graph.value?.edges || []).some((e) => e.stp?.blocked?.length))
const stats = computed(() => topologyStore.stats)

// --- View settings (models/topology-view.js) ---

const mapSettings = ref(readMapView())
watch(mapSettings, writeMapView)
const visible = computed(() => visibleGraph(graph.value, mapSettings.value))
// A ride may pass through anything, so nothing is hidden while one is open.
const shownGraph = computed(() => {
  if (!is3d.value || !rideOpen.value) return visible.value
  return mapSettings.value.beyond || !graph.value.beyond ? graph.value : { ...graph.value, beyond: null }
})
const hidden = computed(() => hiddenSummary(graph.value, shownGraph.value))
// Saved positions with unsaved moves on top: hiding and showing devices lays
// the map out again, and must not undo a drag.
const layoutPositions = computed(() => (pendingPositions.value
  ? { ...topologyStore.layout.positions, ...pendingPositions.value }
  : topologyStore.layout.positions))

const siteItems = computed(() => [
  { title: 'All sites', value: null },
  ...topologyStore.sites.map((s) => ({ title: s, value: s }))
])

const siteModel = computed({
  get: () => topologyStore.site,
  set: (value) => { topologyStore.site = value }
})

// Tunnel-only nodes (another site's VTEP) are drawn only with the VXLAN overlay.
const searchItems = computed(() => shownGraph.value.nodes
  .filter((n) => n.kind !== 'subnet' && (!n.data.tunnelOnly || overlay.value === 'vxlan'))
  .map((n) => ({
    title: [n.data.name, n.data.ipAddress || n.data.mgmtIp].filter(Boolean).join(' · '),
    value: n.id
  })))

// --- VLAN overlay ---

const vlans = computed(() => graph.value.vlans || [])
const vlanItems = computed(() => vlans.value.map((v) => ({ title: vlanTitle(v), value: v.id })))
const vlanModel = computed({
  get: () => selectedVlan.value,
  set: (value) => { selectedVlan.value = value ?? null }
})
const selectedVlanEntry = computed(() => vlans.value.find((v) => v.id === selectedVlan.value) || null)
const vlanRoles = computed(() => vlanNodeRoles(selectedVlanEntry.value, graph.value.nodes))
const mismatchCount = computed(() => graph.value.edges.filter((e) => edgeMismatch(e)).length)
// 2D shows one thing at a time: a picked VLAN or the VXLAN overlay takes the links.
const mismatchesDisabled = computed(() => !is3d.value && (selectedVlan.value !== null || overlay.value === 'vxlan'))

// --- VXLAN overlay ---

const overlayItems = [
  { title: 'VLAN', value: 'vlan' },
  { title: 'VXLAN', value: 'vxlan' }
]
const overlayModel = computed({
  get: () => overlay.value,
  set: (value) => { overlay.value = value || 'vlan' }
})
const vxlan = computed(() => graph.value.vxlan || { tunnels: [], vnis: [], unresolved: [] })
const vniItems = computed(() => vxlan.value.vnis.map((v) => ({ title: vniTitle(v), value: v.vni })))
const vniModel = computed({
  get: () => selectedVni.value,
  set: (value) => { selectedVni.value = value ?? null }
})
const selectedVniEntry = computed(() => vxlan.value.vnis.find((v) => v.vni === selectedVni.value) || null)
const vxlanRoles = computed(() => vxlanNodeRoles(selectedVni.value === null ? null : selectedVniEntry.value, graph.value.nodes))
const legendUnresolved = computed(() => (selectedVni.value === null
  ? vxlan.value.unresolved
  : vxlan.value.unresolved.filter((u) => u.vnis.includes(selectedVni.value))))

function showVni(vni) {
  overlay.value = 'vxlan'
  selectedVni.value = vni
}

// --- path trace (3D only; models/topology-path.js) ---

const rideOpen = ref(false)
const rideFrom = ref(null)
const rideTo = ref(null)
const rideIndex = ref(0)
const ridePlaying = ref(false)
const rideSpeed = ref(1)
let rideTimer = null

const rideItems = computed(() => searchItems.value.filter((i) => nodesById.value.get(i.value)?.kind !== 'subnet'))
// The ride stays on one VLAN's tier (picked on the ride bar among the shown
// layers; the only one when there is one), and may cross the VXLAN plane.
const rideWithin = ref(null)
const rideVlan = computed(() => (layerVlans.value.includes(rideWithin.value) ? rideWithin.value : null))
const rideVni = computed(() => (layerVxlan.value ? selectedVni.value : null))
// An end is a map node id, or a host found by the ride bar's search
// (`host:<mac>@<switch>`, resolved from rideHosts; models/topology-endpoints.js).
const rideHosts = ref(new Map())
function rememberHosts(hosts) {
  const next = new Map(rideHosts.value)
  for (const h of hosts) next.set(h.key, h)
  rideHosts.value = next
}
const endpointOf = (value) => (String(value).startsWith('host:') ? rideHosts.value.get(value) || null : { kind: 'node', id: value })
const endpointName = (value) => (String(value).startsWith('host:') ? rideHosts.value.get(value)?.name || 'the host' : nodeName(value))
const ridePath = computed(() => (rideFrom.value && rideTo.value
  ? traceEndpoints(graph.value, endpointOf(rideFrom.value), endpointOf(rideTo.value), { vlan: rideVlan.value, vni: rideVni.value, layers: layerVlans.value })
  : null))
const rideHint = computed(() => {
  const vlan = rideVlan.value
  const vni = rideVni.value
  // A host's own VLAN decides its part of the path, not "Within".
  if ([rideFrom.value, rideTo.value].some((v) => String(v).startsWith('host:'))) {
    return layerVxlan.value && vni === null ? 'Pick a VNI to follow VXLAN tunnels.' : 'Each host\'s part of the path stays in its own VLAN.'
  }
  if (layerVxlan.value && vni === null) return `${vlan !== null ? `On the VLAN ${vlan} layer. ` : ''}Pick a VNI to follow VXLAN tunnels.`
  if (vlan !== null && vni !== null) return `On the VLAN ${vlan} layer: only links that carry it, and VNI ${vni} tunnels where a VTEP maps it to VLAN ${vlan}.`
  if (vlan !== null) return `On the VLAN ${vlan} layer: only links that carry it.`
  if (vni !== null) return `Can cross tunnels that carry VNI ${vni}.`
  return ''
})
watch(layerVlans, (layers) => {
  if (!layers.includes(rideWithin.value)) rideWithin.value = layers.length === 1 ? layers[0] : null
}, { immediate: true })

/** One short line per tier: "11 devices · routed on 2 · 4 with no path to a gateway". */
function layerLine(entry) {
  if (!entry) return 'no device on this map carries it'
  const parts = [`${entry.devices.length} device${entry.devices.length === 1 ? '' : 's'}`]
  parts.push(entry.routedOn.length ? `routed on ${entry.routedOn.length}` : 'not routed here')
  const cut = entry.islands.reduce((n, group) => n + group.length, 0)
  if (cut) parts.push(`${cut} with no path to a gateway`)
  if (entry.vnis?.length) parts.push(`VNI ${entry.vnis.join(', ')}`)
  if (entry.edge?.devices) parts.push(edgeCountText(entry.edge))
  if (entry.edge?.managed) parts.push(`managed on ${entry.edge.managed}`)
  return parts.join(' · ')
}

const layerLegend = computed(() => layerVlans.value.map((vlan, i) => ({
  vlan,
  color: LAYER_COLORS[i % LAYER_COLORS.length],
  entry: vlans.value.find((v) => v.id === vlan) || null
})))

function openRide(fromId) {
  const node = fromId && nodesById.value.get(fromId)
  if (node && !['subnet', 'cloud', 'hop'].includes(node.kind)) rideFrom.value = fromId
  closePanel()
  rideOpen.value = true
}

function closeRide() {
  rideOpen.value = false
  ridePlaying.value = false
}

function stopRideTimer() {
  clearTimeout(rideTimer)
  rideTimer = null
}

// Playing: each arrival waits a moment, then moves on to the next stop.
function onRideArrived(index) {
  stopRideTimer()
  if (!ridePlaying.value || index !== rideIndex.value) return
  if (index >= (ridePath.value?.hops.length || 0)) {
    ridePlaying.value = false
    return
  }
  rideTimer = setTimeout(() => { rideIndex.value = index + 1 }, 700 / rideSpeed.value)
}

watch(ridePlaying, (playing) => {
  stopRideTimer()
  if (playing) onRideArrived(rideIndex.value)
})

watch(ridePath, () => {
  ridePlaying.value = false
  rideIndex.value = 0
})

// Switching views carries the overlay across: one VLAN or VXLAN in 2D,
// the 2D choice as the layers in 3D.
watch(is3d, (on) => {
  if (on) {
    if (!layerVlans.value.length && overlay.value === 'vlan' && selectedVlan.value !== null) layerVlans.value = [selectedVlan.value]
    layerVxlan.value = layerVxlan.value || overlay.value === 'vxlan'
    return
  }
  closeRide()
  overlay.value = layerVxlan.value ? 'vxlan' : 'vlan'
  if (!layerVxlan.value) selectedVlan.value = layerVlans.value[0] ?? null
})

onBeforeUnmount(stopRideTimer)

const progressText = computed(() => {
  const p = topologyStore.progress
  return p ? `${p.done}/${p.total}` : ''
})

const showNoLinksHint = computed(() => !topologyStore.loading && graph.value.nodes.length > 0 && !graph.value.edges.length)

const lastCollectedText = computed(() => {
  const times = graph.value.nodes
    .map((n) => n.data.topology?.lastSuccessAt)
    .filter(Boolean)
    .map((t) => new Date(t).getTime())
  return times.length ? formatTime(new Date(Math.max(...times))) : ''
})

const nodesById = computed(() => new Map([...graph.value.nodes, ...(graph.value.beyond?.nodes || [])].map((n) => [n.id, n])))
const selectedCloudLines = computed(() => (graph.value.beyond?.edges || []).filter((e) => e.source === selected.value?.id))

// Read from the graph, not the selection, so it follows live updates.
const selectedStatus = computed(() => DeviceStatusInfo[effectiveStatus(nodesById.value.get(selected.value?.id)?.data)] || DeviceStatusInfo.unknown)

// Links touching the selected node, from its point of view.
const selectedLinks = computed(() => {
  if (!selected.value) return []
  const id = selected.value.id
  return graph.value.edges
    .filter((e) => e.source === id || e.target === id)
    .map((e) => {
      const mine = e.source === id
      const otherId = mine ? e.target : e.source
      const other = nodesById.value.get(otherId)
      return {
        id: e.id,
        otherId,
        otherName: other?.data.name || otherId,
        ghost: other?.kind === 'ghost',
        localPort: mine ? e.sourcePort : e.targetPort,
        remotePort: mine ? e.targetPort : e.sourcePort
      }
    })
    .sort((a, b) => comparePorts(a.localPort, b.localPort))
})

// Tunnels touching the selected node.
const selectedTunnels = computed(() => {
  if (!selected.value) return []
  const id = selected.value.id
  return vxlan.value.tunnels
    .filter((t) => t.source === id || t.target === id)
    .map((t) => ({ id: t.id, tunnel: t, otherName: nodeName(t.source === id ? t.target : t.source) }))
})

// --- helpers ---

const nodeName = (id) => nodesById.value.get(id)?.data.name || id

function nodeVlanText(v) {
  if (!v) return 'Not read (AOS-CX REST, Mist, and switches read through Central)'
  if (!v.source) return 'No VLAN data'
  if (v.inferred) return `${vlanRangeText(v.ids) || 'None'} · inferred from the switch port it is on`
  return `${vlanRangeText(v.ids) || 'None'} · via ${v.source}${v.collectedAt ? `, ${formatTime(v.collectedAt)}` : ''}`
}

function edgeEnds(edge) {
  return [
    { id: edge.source, port: edge.sourcePort },
    { id: edge.target, port: edge.targetPort }
  ].map((end) => {
    const node = nodesById.value.get(end.id)
    return { ...end, name: node?.data.name || end.id, ghost: node?.kind === 'ghost', known: !!edge.vlans?.known?.[end.id] }
  })
}

const endName = (edge, id) => edgeEnds(edge).find((e) => e.id === id)?.name || id
const endPort = (edge, id) => edgeEnds(edge).find((e) => e.id === id)?.port
const edgeTitle = (edge) => edgeEnds(edge).map((e) => e.name).join(' ↔ ')

const edgeStatusText = (status) => ({
  carried: 'carried across this link',
  pruned: 'not allowed on one side of this link',
  absent: 'not carried on this link',
  unknown: 'unknown: an end has no VLAN data'
}[status])

const tunnelTitle = (t) => `${nodeName(t.source)} ↔ ${nodeName(t.target)}`

/** Each end of a tunnel: its addresses and what it reports, or that it lists no peer. */
function tunnelEnds(t) {
  return [t.source, t.target].map((id) => {
    const end = t.ends[id]
    let text
    if (end) {
      const state = end.up === false ? 'not operational' : end.up ? 'operational' : 'state unknown'
      text = `${end.localIp || '?'} → ${end.remoteIp} · ${end.origins.join(', ') || 'origin unknown'} · ${state}`
    } else {
      text = t.known[id] ? 'Lists no peer for the other VTEP' : 'Not read (no VXLAN data)'
    }
    return { id, name: nodeName(id), text }
  })
}

/** The local VLAN/VRF each end maps a VNI to, e.g. "VLAN 110 ↔ VLAN 110". */
function tunnelVniVlans(t, vni) {
  return [t.source, t.target].map((id) => {
    const v = nodesById.value.get(id)?.data.vxlan?.vnis.find((x) => x.vni === vni)
    return v ? vniMapText(v).replace(/^\d+ → /, '') : '?'
  }).join(' ↔ ')
}

const statusTextClass = (status) => ({ 'one-sided': 'text-warning', down: 'text-error' }[status] || '')

const typeInfo = (type) => DeviceTypeInfo[type] || { icon: 'mdi-help-network', color: 'grey' }

function deviceSubtitle(data) {
  const vendor = VendorInfo[data.vendor]?.label
  return [data.model, vendor].filter(Boolean).join(' · ')
}

function neighborStatusText(t) {
  if (!t) return 'Not collected yet'
  if (t.status === 'ok') return `${t.neighborCount} neighbor${t.neighborCount === 1 ? '' : 's'} via ${t.source}`
  return t.reason || t.status
}

const hasLive = (data) => !!liveStateMode(data.platform)

function formatTime(value) {
  if (!value) return ''
  const date = new Date(value)
  const diff = Date.now() - date.getTime()
  if (diff < 60 * 1000) return 'just now'
  if (diff < 3600 * 1000) return `${Math.round(diff / 60000)} min ago`
  if (diff < 24 * 3600 * 1000) return `${Math.round(diff / 3600000)} h ago`
  return date.toLocaleString()
}

function changeTitle(change) {
  const remote = (r) => (r ? `${r.sysName || r.chassisId}${r.portId ? ` (${r.portId})` : ''}` : '?')
  if (change.type === 'link.added') return `Link up to ${remote(change.data?.remote)}`
  if (change.type === 'link.removed') return `Link gone: ${remote(change.data?.remote)}`
  return `Now ${remote(change.data?.after)}, was ${remote(change.data?.before)}`
}

const changeIcon = (type) => ({
  'link.added': 'mdi-link-variant-plus',
  'link.removed': 'mdi-link-variant-off',
  'link.changed': 'mdi-swap-horizontal'
}[type] || 'mdi-link-variant')

const changeColor = (type) => ({ 'link.added': 'success', 'link.removed': 'error', 'link.changed': 'warning' }[type] || 'grey')

// --- actions ---

async function load() {
  try {
    await Promise.all([topologyStore.fetchLayout(), topologyStore.fetchGraph()])
  } catch (error) {
    notifications.showError(error.userMessage || 'Failed to load the network map')
  }
}

async function selectNode(node) {
  selectedEdge.value = null
  selectedTunnel.value = null
  selectedLine.value = null
  selected.value = nodesById.value.get(node.id) || null
  panel.value = selected.value ? 'node' : null
  selectedChanges.value = []
  if (selected.value?.kind === 'device') {
    const deviceId = selected.value.data.deviceId
    try {
      const response = await topologyService.getChanges({
        deviceId,
        since: new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString(),
        limit: 10
      })
      if (selected.value?.data.deviceId === deviceId) selectedChanges.value = response.data || []
    } catch {
      // The panel works without history.
    }
  }
}

function selectEdge(edge) {
  if (edge?.tunnel) {
    openTunnel(edge)
    return
  }
  selected.value = null
  selectedTunnel.value = null
  selectedLine.value = null
  if (edge?.beyond) {
    selectedEdge.value = null
    selectedLine.value = graph.value.beyond?.edges.find((e) => e.id === edge.id) || null
    panel.value = selectedLine.value ? 'beyond' : null
    return
  }
  selectedEdge.value = graph.value.edges.find((e) => e.id === edge?.id) || null
  panel.value = selectedEdge.value ? 'edge' : null
}

function openTunnel(tunnel) {
  selected.value = null
  selectedLine.value = null
  selectedEdge.value = null
  selectedTunnel.value = vxlan.value.tunnels.find((t) => t.id === tunnel?.id) || null
  panel.value = selectedTunnel.value ? 'tunnel' : null
}

function closePanel() {
  panel.value = null
  selected.value = null
  selectedEdge.value = null
  selectedTunnel.value = null
  selectedLine.value = null
}

function focus(nodeId) {
  if (!nodesById.value.has(nodeId)) return
  canvas.value?.focusNode(nodeId)
  selectNode({ id: nodeId })
}

// --- clouds drawn by hand (components/topology/MapCloudDialog.vue) ---

const cloudDialog = ref(false)
const cloudEdited = ref(null)
const cloudFrom = ref(null)
const cloudItems = computed(() => graph.value.nodes
  .filter((n) => ['device', 'ghost'].includes(n.kind) && !n.data.tunnelOnly)
  .map((n) => ({ value: n.id, title: n.data.name || n.id }))
  .sort((a, b) => a.title.localeCompare(b.title)))

function openCloudDialog(from = null, cloud = null) {
  cloudFrom.value = from
  cloudEdited.value = cloud
  cloudDialog.value = true
}

function onCloudSaved() {
  // The toggle may be off: a cloud just drawn should be seen.
  if (!mapSettings.value.beyond) mapSettings.value = { ...mapSettings.value, beyond: true }
  if (selected.value) selected.value = nodesById.value.get(selected.value.id) || null
  if (!selected.value) closePanel()
  notifications.showSuccess('Cloud saved')
}

function wanTitle(wan) {
  if (wan.uplinks.length) return `${wan.uplinks.length} WAN uplink${wan.uplinks.length === 1 ? '' : 's'}`
  return wan.routes.length ? 'Default route' : wan.publicIp ? 'Reaches the Internet' : 'Not read'
}

async function openChanges() {
  selected.value = null
  panel.value = 'changes'
  await topologyStore.fetchChanges({ sinceHours: changesWindow.value }).catch(() => {})
}

function onMoved(positions) {
  pendingPositions.value = { ...pendingPositions.value, ...positions }
  topologyStore.markLayoutDirty()
}

async function saveLayout() {
  if (!pendingPositions.value) return
  try {
    // Saving replaces the whole layout: keep the places of devices the view hides.
    await topologyStore.saveLayout(Object.fromEntries(
      Object.entries(layoutPositions.value).filter(([id]) => nodesById.value.has(id))
    ))
    notifications.showSuccess('Layout saved')
  } catch (error) {
    notifications.showError(error.userMessage || 'Failed to save the layout')
  }
}

async function refreshTopology() {
  starting.value = true
  try {
    await topologyStore.collect()
  } catch (error) {
    notifications.showError(error.userMessage || 'Failed to start the topology refresh')
  } finally {
    starting.value = false
  }
}

function openImport(ghost) {
  const linkedDevice = selectedLinks.value
    .map((l) => nodesById.value.get(l.otherId))
    .find((n) => n?.kind === 'device')
  importTarget.value = ghost.data.discovered
  importDefaults.value = {
    name: ghost.data.sysName || '',
    type: ghost.data.guessedType,
    location: linkedDevice?.data.location || ''
  }
  showImport.value = true
}

async function onImported(response) {
  notifications.showSuccess(response?.merged ? 'Scan data merged into the existing device' : 'Device imported')
  closePanel()
  await topologyStore.fetchGraph().catch(() => {})
}

// --- watchers ---

watch(() => [topologyStore.site, topologyStore.includeDiscovered], () => {
  closePanel()
  pendingPositions.value = null
  load()
})

watch(changesWindow, (hours) => topologyStore.fetchChanges({ sinceHours: hours }).catch(() => {}))

// The overlay and its value live in the URL, so a view can be linked.
watch([overlay, selectedVlan, selectedVni, mapView, layerVlans, layerVxlan], ([mode, vlan, vni, view, layers, vxlanLayer]) => {
  const three = view === '3d'
  if (!three && (vlan !== null || mode === 'vxlan')) showMismatches.value = false
  const vxlanOn = three ? vxlanLayer : mode === 'vxlan'
  router.replace({
    query: {
      ...route.query,
      view: three ? '3d' : undefined,
      overlay: vxlanOn ? 'vxlan' : undefined,
      vlan: !three && mode === 'vlan' ? vlan ?? undefined : undefined,
      vlans: three && layers.length ? layers.join(',') : undefined,
      vni: vxlanOn ? vni ?? undefined : undefined
    }
  })
})

watch(searchModel, (id) => {
  if (id) focus(id)
})

// A collection finished: refetch, and say what it found.
watch(() => topologyStore.staleAt, async () => {
  const run = topologyStore.lastRun
  await topologyStore.fetchGraph().catch(() => {})
  if (run && run.trigger === 'manual') {
    const parts = [`${run.ok} of ${run.total} devices read`]
    if (run.changes) parts.push(`${run.changes} link change${run.changes === 1 ? '' : 's'}`)
    if (run.failed) parts.push(`${run.failed} failed`)
    notifications.showSuccess(parts.join(', '), 'Topology refreshed', { history: true })
  }
  if (panel.value === 'changes') topologyStore.fetchChanges({ sinceHours: changesWindow.value }).catch(() => {})
})

onMounted(async () => {
  await load()
  // A link to one device (?device=<id>, from the event panel) selects it.
  if (!route.query.device) return
  const node = graph.value.nodes.find((n) => n.data?.deviceId === route.query.device)
  if (!node) return
  await nextTick()
  focus(node.id)
})
</script>

<style scoped>
.network-map {
  display: flex;
  flex-direction: column;
  /* The viewport under the app bar and status bar (v-main's layout offsets). */
  height: calc(100dvh - var(--v-layout-top, 0px) - var(--v-layout-bottom, 0px));
  min-height: 480px;
  padding: 16px;
}

.map-card {
  position: relative;
  flex: 1 1 auto;
  min-height: 400px;
  overflow: hidden;
}

.map-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-block: 8px;
}

.map-field {
  flex: 10 1 0;
}

/* The fields get the spare room first (their flex-grow is ten times this). */
.map-toolbar .v-spacer {
  flex-grow: 1;
}

.map-toolbar.tight {
  gap: 6px;
  padding-inline: 8px;
}

.tight .map-field :deep(.v-field) {
  --v-field-padding-start: 10px;
  --v-field-padding-end: 4px;
}

.tight .map-field :deep(.v-field__prepend-inner) {
  display: none;
}

.map-field-site {
  max-width: 220px;
  min-width: 90px;
}

.map-field-search {
  flex-grow: 15;
  max-width: 280px;
  min-width: 110px;
}

.map-field-vlan {
  flex-grow: 15;
  max-width: 240px;
  min-width: 110px;
}

.map-field-layers {
  flex-grow: 20;
  max-width: 360px;
  min-width: 130px;
}

.map-toolbar.folded {
  flex-wrap: wrap;
}

.folded .map-field {
  flex: 1 1 200px;
  max-width: none;
  min-width: 0;
}

/* Search and the options toggle share the first line. */
.folded .map-field-search {
  flex: 1 1 calc(100% - 64px);
  order: -2;
}

.folded .map-options-toggle {
  order: -1;
}

.swatch-transit {
  width: 14px;
  height: 9px;
  border: 1.5px dashed rgb(var(--v-theme-primary-text));
  border-radius: 2px;
}

.layer-pick {
  margin-right: 8px;
  white-space: nowrap;
}

.layer-swatch {
  display: inline-block;
  width: 10px;
  height: 10px;
  margin-right: 4px;
  border-radius: 2px;
  vertical-align: middle;
}

.map-field-overlay {
  max-width: 120px;
  min-width: 100px;
}

.legend-toggle {
  display: block;
  width: 100%;
  text-align: start;
  cursor: pointer;
}

/* Not d-flex: its !important display would beat v-show on phones. */
.map-view-toggle {
  display: flex;
  align-items: center;
  gap: 4px;
}

@media (max-width: 599.98px) {
  .network-map {
    min-height: 420px;
    padding: 8px;
  }

  .map-card {
    min-height: 300px;
  }
}

.map-hint {
  position: absolute;
  top: 12px;
  left: 12px;
  right: 12px;
  z-index: 5;
  max-width: 720px;
}

.map-legend {
  position: absolute;
  top: 12px;
  left: 12px;
  z-index: 5;
  max-width: min(460px, calc(100% - 24px));
  padding: 8px 12px;
  border-radius: 8px;
  background: rgb(var(--v-theme-surface));
  border: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
}

.swatch {
  display: inline-block;
  width: 18px;
  height: 0;
  vertical-align: middle;
  border-top: 3px solid rgb(var(--v-theme-primary));
}

.swatch-pruned {
  border-top-style: dashed;
  border-top-color: rgb(var(--v-theme-warning));
}

.swatch-tunnel {
  border-top-style: dashed;
}

.swatch-tunnel-one-sided {
  border-top-color: rgb(var(--v-theme-warning));
}

.swatch-tunnel-down {
  border-top-color: rgb(var(--v-theme-error));
}

.swatch-stp {
  border-top-width: 2px;
  border-top-style: dashed;
  border-top-color: rgba(var(--v-theme-on-surface), 0.45);
}

.swatch-unknown {
  border-top-width: 2px;
  border-top-style: dotted;
  border-top-color: rgba(var(--v-theme-on-surface), 0.45);
}

.empty-state {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 24px;
}

.wrap-title :deep(.v-list-item-title) {
  white-space: normal;
}
</style>
