<template>
  <v-dialog 
    v-model="show" 
    max-width="800px"
    :fullscreen="$vuetify.display.xs" 
    persistent
    scrollable
  >
    <v-card>
      <v-card-title class="d-flex flex-wrap align-center justify-space-between ga-2">
        <div class="d-flex align-center">
          <v-icon 
            :color="nodeTypeColor" 
            class="mr-3" 
            size="24"
          >
            {{ nodeTypeIcon }}
          </v-icon>
          <div>
            <div class="text-h6">Configure {{ nodeTypeLabel }}</div>
            <div class="text-caption text-medium-emphasis">{{ node?.id }}</div>
          </div>
        </div>
        
        <v-btn 
          variant="text" 
          size="small" 
          icon="mdi-close"
          @click="handleCancel"
        />
      </v-card-title>
      
      <v-divider></v-divider>
      
      <v-card-text class="pa-6">
        <v-form ref="form" v-model="formValid">
          <!-- Trigger Node Configuration -->
          <div v-if="node?.type === 'trigger'">
            <v-select
              v-model="nodeConfig.triggerType"
              label="Trigger Type"
              :items="triggerTypes"
              variant="outlined"
              required
              :rules="[rules.required]"
              @update:model-value="onTriggerTypeChange"
            />
            
            <!-- Alert Trigger -->
            <div v-if="nodeConfig.triggerType === 'alert'">
              <v-select
                v-model="nodeConfig.config.event"
                label="When"
                :items="ALERT_TRIGGER_EVENTS"
                variant="outlined"
                :rules="[rules.required]"
              />
              <v-select
                v-model="nodeConfig.config.rules"
                label="Alert rules"
                :items="alertRuleItems"
                variant="outlined"
                multiple
                chips
                closable-chips
                hint="Leave empty for every rule. Alerts raised by automations never start one."
                persistent-hint
                class="mb-4"
              />
              <v-select
                v-model="nodeConfig.config.minSeverity"
                label="Minimum severity"
                :items="ALERT_SEVERITIES"
                item-title="title"
                item-value="value"
                variant="outlined"
                clearable
              />
              <v-select
                v-model="nodeConfig.config.deviceGroupId"
                label="Only devices in group"
                :items="deviceGroups"
                item-title="name"
                item-value="id"
                variant="outlined"
                clearable
                hint="Optional. The run gets the alert's device; alerts without a device never match a group."
                persistent-hint
              />
            </div>

            <!-- Configuration Change Trigger -->
            <div v-if="nodeConfig.triggerType === 'config-change'">
              <v-alert type="info" variant="tonal" density="compact" class="mb-4">
                Changes are found when a config backup runs (scheduled, manual, or a Create Backup step),
                so this fires as often as your backup schedule. A device's first backup never fires it.
              </v-alert>
              <v-select
                v-model="nodeConfig.config.kinds"
                label="Configuration kinds"
                :items="CONFIG_CHANGE_KINDS"
                variant="outlined"
                multiple
                chips
                closable-chips
                hint="Leave empty for any change."
                persistent-hint
                class="mb-4"
              />
              <v-select
                v-model="nodeConfig.config.deviceGroupId"
                label="Only devices in group"
                :items="deviceGroups"
                item-title="name"
                item-value="id"
                variant="outlined"
                clearable
                hint="Optional. The run gets the changed device."
                persistent-hint
              />
            </div>

            <!-- Device Status Trigger -->
            <div v-if="nodeConfig.triggerType === 'device-status'">
              <v-select
                v-model="nodeConfig.config.deviceName"
                label="Device"
                :items="availableDevices"
                variant="outlined"
                required
                :rules="[rules.required]"
              />
              <v-select
                v-model="nodeConfig.config.status"
                label="Status Condition"
                :items="statusConditions"
                variant="outlined"
                required
                :rules="[rules.required]"
              />
            </div>
            
            <!-- Schedule Trigger -->
            <div v-if="nodeConfig.triggerType === 'schedule'">
              <div class="d-flex flex-wrap ga-2 mb-3">
                <v-chip
                  v-for="preset in SCHEDULE_PRESETS"
                  :key="preset.value"
                  size="small"
                  variant="outlined"
                  @click="nodeConfig.config.schedule = preset.value"
                >
                  {{ preset.title }}
                </v-chip>
              </div>
              <v-text-field
                v-model="nodeConfig.config.schedule"
                label="Cron expression"
                variant="outlined"
                required
                :rules="[rules.required, () => !scheduleError || scheduleError]"
                placeholder="0 2 * * *"
                hint="minute hour day-of-month month day-of-week"
                persistent-hint
                class="mb-4"
              />
              <v-autocomplete
                v-model="nodeConfig.config.timezone"
                label="Timezone"
                :items="timezones"
                variant="outlined"
                :rules="[rules.required]"
              />
              <div v-if="nextRuns.length" class="text-caption text-medium-emphasis mb-4">
                Next runs: {{ nextRuns.join(' · ') }}
              </div>
            </div>

            <!-- Run targets (Manual and Schedule triggers) -->
            <div v-if="['manual', 'schedule'].includes(nodeConfig.triggerType)">
              <v-autocomplete
                v-model="nodeConfig.config.deviceIds"
                label="Run on devices"
                :items="targetDevices"
                item-title="name"
                item-value="id"
                variant="outlined"
                multiple
                chips
                closable-chips
                class="mb-2"
              />
              <v-select
                v-model="nodeConfig.config.deviceGroupIds"
                label="Run on device groups"
                :items="deviceGroups"
                item-title="name"
                item-value="id"
                variant="outlined"
                multiple
                chips
                closable-chips
                hint="One run per device. Leave both empty for a single run with no device (steps that need one can't run then)."
                persistent-hint
              />
            </div>

            <!-- Threshold Trigger -->
            <div v-if="nodeConfig.triggerType === 'threshold'">
              <v-select
                v-model="nodeConfig.config.metric"
                label="Metric"
                :items="availableMetrics"
                variant="outlined"
                required
                :rules="[rules.required]"
              />
              <v-select
                v-model="nodeConfig.config.operator"
                label="Operator"
                :items="operators"
                variant="outlined"
                required
                :rules="[rules.required]"
              />
              <v-text-field
                v-model="nodeConfig.config.value"
                label="Threshold Value"
                variant="outlined"
                type="number"
                required
                :rules="[rules.required, rules.number]"
              />
            </div>
          </div>
          
          <!-- Condition Node Configuration -->
          <div v-if="node?.type === 'condition'">
            <v-select
              v-model="nodeConfig.conditionType"
              label="Condition Type"
              :items="conditionTypes"
              variant="outlined"
              required
              :rules="[rules.required]"
              @update:model-value="onConditionTypeChange"
            />
            
            <!-- Device Property Condition -->
            <div v-if="nodeConfig.conditionType === 'device-property'">
              <v-select
                v-model="nodeConfig.config.property"
                label="Device Property"
                :items="DEVICE_PROPERTY_OPTIONS"
                variant="outlined"
                required
                :rules="[rules.required]"
              />
              <v-select
                v-model="nodeConfig.config.operator"
                label="Operator"
                :items="DEVICE_PROPERTY_OPERATORS"
                variant="outlined"
                required
                :rules="[rules.required]"
              />
              <v-text-field
                v-model="nodeConfig.config.value"
                label="Value"
                variant="outlined"
                hint="Compared without regard to case, e.g. offline, aos-cx, switch"
                persistent-hint
              />
            </div>

            <!-- Alert Severity Condition -->
            <div v-if="nodeConfig.conditionType === 'alert-severity'">
              <v-select
                v-model="nodeConfig.config.operator"
                label="Severity is"
                :items="ALERT_SEVERITY_OPERATORS"
                variant="outlined"
                :rules="[rules.required]"
              />
              <v-select
                v-model="nodeConfig.config.severity"
                label="Severity"
                :items="ALERT_SEVERITIES"
                item-title="title"
                item-value="value"
                variant="outlined"
                :rules="[rules.required]"
              />
              <p class="text-caption text-medium-emphasis">
                Connect the green output for a match and the red one for no match.
              </p>
            </div>
            
            <!-- Time Window Condition -->
            <div v-if="nodeConfig.conditionType === 'time-window'">
              <v-text-field
                v-model="nodeConfig.config.startTime"
                label="Start Time"
                variant="outlined"
                type="time"
                required
                :rules="[rules.required]"
              />
              <v-text-field
                v-model="nodeConfig.config.endTime"
                label="End Time"
                variant="outlined"
                type="time"
                required
                :rules="[rules.required]"
              />
              <v-select
                v-model="nodeConfig.config.days"
                label="Days of Week"
                :items="WEEKDAYS"
                variant="outlined"
                multiple
                chips
                closable-chips
                hint="Leave empty for every day. A window past midnight (22:00–06:00) belongs to the day it starts on."
                persistent-hint
                class="mb-4"
              />
              <v-autocomplete
                v-model="nodeConfig.config.timezone"
                label="Timezone"
                :items="timezones"
                variant="outlined"
                :rules="[rules.required]"
              />
              <p class="text-caption text-medium-emphasis">
                Connect the green output for runs inside the window and the red one for runs outside it.
              </p>
            </div>
            
            <!-- Step Output Condition: branch on an AI step's answer -->
            <div v-if="nodeConfig.conditionType === 'step-output'">
              <v-combobox
                v-model="nodeConfig.config.step"
                label="AI step's answer name"
                :items="aiStepKeys"
                variant="outlined"
                :rules="[rules.required]"
                :hint="aiStepKeys.length ? 'An AI Analyze or AI Investigate step that runs before this one' : 'Add an AI Analyze or AI Investigate step before this one first'"
                persistent-hint
                class="mb-4"
              />
              <v-select
                v-model="nodeConfig.config.field"
                label="Field"
                :items="STEP_OUTPUT_FIELDS"
                variant="outlined"
                :rules="[rules.required]"
                @update:model-value="onStepFieldChange"
              />
              <v-select
                v-model="nodeConfig.config.operator"
                label="Operator"
                :items="stepOutputField?.ranked || stepOutputField?.number ? RANKED_OPERATORS : TEXT_OPERATORS"
                variant="outlined"
                :rules="[rules.required]"
              />
              <v-select
                v-if="stepOutputField?.ranked"
                v-model="nodeConfig.config.value"
                label="Value"
                :items="stepOutputField.ranked"
                variant="outlined"
                :rules="[rules.required]"
              />
              <v-text-field
                v-else-if="stepOutputField?.number"
                v-model="nodeConfig.config.value"
                label="Value"
                type="number"
                min="0"
                variant="outlined"
                :rules="[rules.wholeNumber]"
              />
              <v-text-field
                v-else
                v-model="nodeConfig.config.value"
                label="Value"
                variant="outlined"
                hint="Compared without regard to case. For a label, one of the AI step's labels."
                persistent-hint
              />
              <p class="text-caption text-medium-emphasis mt-2">
                Connect the green output for a match and the red one for no match.
              </p>
            </div>

            <!-- User Approval Condition: the run waits for a person's decision -->
            <div v-if="nodeConfig.conditionType === 'user-approval'">
              <v-alert type="info" variant="tonal" density="compact" class="mb-4">
                The run stops here until someone approves or rejects it in Run History. Connect the
                green output for approved and the red one for rejected or no decision in time. Put it
                before any step an AI answer should not trigger on its own.
              </v-alert>
              <v-textarea
                v-model="nodeConfig.config.message"
                label="What to ask"
                variant="outlined"
                rows="3"
                auto-grow
                :counter="APPROVAL.MAX_MESSAGE_CHARS"
                :rules="[rules.approvalMessage]"
                :hint="`Placeholders work here, e.g. {{device.name}} or an AI step's {{steps.<name>.summary}}. Empty: “Approve the next steps of …?”`"
                persistent-hint
                placeholder="Restart the uplink on {{device.name}}? {{steps.probe.summary}}"
                class="mb-4"
              />
              <div class="d-flex flex-wrap ga-2">
                <v-select
                  v-model="nodeConfig.config.minRole"
                  label="Who may decide"
                  :items="APPROVAL_ROLES"
                  variant="outlined"
                  class="ai-field"
                />
                <v-select
                  v-model="nodeConfig.config.timeoutMinutes"
                  label="Wait up to"
                  :items="APPROVAL_WAITS"
                  variant="outlined"
                  hint="Then the red output is taken"
                  persistent-hint
                  class="ai-field"
                />
              </div>
              <v-select
                v-model="nodeConfig.config.channelId"
                label="Tell a channel (optional)"
                :items="notificationChannels"
                item-title="name"
                item-value="id"
                variant="outlined"
                clearable
                :hint="notificationChannels.length ? 'Sends the question with a link to the run; people with the app open also see it in the status bar' : channelHint"
                persistent-hint
                class="mt-2"
              />
            </div>
          </div>
          
          <!-- Action Node Configuration -->
          <div v-if="node?.type === 'action'">
            <v-select
              v-model="nodeConfig.actionType"
              label="Action Type"
              :items="actionTypes"
              variant="outlined"
              required
              :rules="[rules.required]"
              @update:model-value="onActionTypeChange"
            />
            
            <!-- Raise Alert Action -->
            <div v-if="nodeConfig.actionType === 'raise-alert'">
              <v-text-field
                v-model="nodeConfig.config.key"
                label="Alert key"
                variant="outlined"
                :rules="[rules.required]"
                hint="Names this alert. One alert per key and device; a Clear Alert step with the same key (in any automation) resolves it."
                persistent-hint
                class="mb-4"
              />
              <v-select
                v-model="nodeConfig.config.severity"
                label="Severity"
                :items="ALERT_SEVERITIES"
                item-title="title"
                item-value="value"
                variant="outlined"
                clearable
                hint="Empty uses the 'Raised by automation' rule's severity (Settings → Alerts)"
                persistent-hint
                class="mb-4"
              />
              <v-text-field
                v-model="nodeConfig.config.title"
                label="Title"
                variant="outlined"
                :rules="[rules.required]"
                :hint="`Placeholders: ${TEMPLATE_HINT}`"
                persistent-hint
                class="mb-4"
              />
              <v-textarea
                v-model="nodeConfig.config.message"
                label="Message"
                variant="outlined"
                rows="2"
              />
            </div>

            <!-- Clear Alert Action -->
            <div v-if="nodeConfig.actionType === 'clear-alert'">
              <v-combobox
                v-model="nodeConfig.config.key"
                label="Alert key"
                :items="raiseKeys"
                variant="outlined"
                :rules="[rules.required]"
                hint="Resolves the open alert a Raise Alert step opened with this key, for the same device. Built-in alerts can't be cleared by an automation."
                persistent-hint
              />
            </div>

            <!-- Acknowledge Alert Action -->
            <div v-if="nodeConfig.actionType === 'acknowledge-alert'">
              <p class="text-body-2 text-medium-emphasis">
                Acknowledges the alert that started this run (needs an Alert trigger). The alert still resolves
                on its own when its condition clears.
              </p>
            </div>

            <!-- Device Reboot Action -->
            <div v-if="nodeConfig.actionType === 'device-reboot'">
              <v-select
                v-model="nodeConfig.config.targetDevices"
                label="Target Devices"
                :items="availableDevices"
                variant="outlined"
                multiple
                chips
                required
                :rules="[rules.required]"
              />
              <v-checkbox
                v-model="nodeConfig.config.waitForReboot"
                label="Wait for devices to come back online"
              />
              <v-text-field
                v-if="nodeConfig.config.waitForReboot"
                v-model="nodeConfig.config.timeoutMinutes"
                label="Timeout (minutes)"
                variant="outlined"
                type="number"
                min="1"
                max="60"
              />
            </div>
            
            <!-- Send Command Action -->
            <div v-if="nodeConfig.actionType === 'send-command'">
              <v-select
                v-model="nodeConfig.config.targetDevices"
                label="Target Devices"
                :items="availableDevices"
                variant="outlined"
                multiple
                chips
                required
                :rules="[rules.required]"
              />
              <v-textarea
                v-model="nodeConfig.config.command"
                label="Command"
                variant="outlined"
                required
                :rules="[rules.required]"
                placeholder="show version"
                rows="3"
              />
              <v-checkbox
                v-model="nodeConfig.config.saveOutput"
                label="Save command output"
              />
            </div>
            
            <!-- HTTP Request Action -->
            <div v-if="nodeConfig.actionType === 'http-request'">
              <v-alert type="info" variant="tonal" density="compact" class="mb-4">
                For Slack, Teams or another webhook, a Notification Channel step is simpler: the channel
                keeps the address. Use this to call an API (a ticketing system, home automation).
                Any answer but 2xx fails the step.
              </v-alert>
              <div class="d-flex flex-wrap ga-2">
                <v-select
                  v-model="nodeConfig.config.method"
                  label="Method"
                  :items="HTTP_METHODS"
                  variant="outlined"
                  class="http-method"
                  :rules="[rules.required]"
                />
                <v-text-field
                  v-model="nodeConfig.config.url"
                  label="URL"
                  variant="outlined"
                  class="flex-grow-1"
                  :rules="[rules.required, rules.templatedUrl]"
                  placeholder="https://api.example.com/hooks/network"
                  hint="Placeholders are URL-encoded. Addresses on the NetHelper host itself are refused."
                  persistent-hint
                />
              </div>
              <div class="text-subtitle-2 mt-4 mb-2">Headers</div>
              <div
                v-for="(header, index) in nodeConfig.config.headers"
                :key="index"
                class="d-flex flex-wrap align-center ga-2"
              >
                <v-text-field
                  v-model="header.name"
                  label="Name"
                  variant="outlined"
                  density="compact"
                  class="http-header-name"
                  :rules="[rules.required, rules.headerName]"
                  placeholder="Authorization"
                />
                <v-text-field
                  v-model="header.value"
                  label="Value"
                  variant="outlined"
                  density="compact"
                  class="flex-grow-1"
                  :type="header.value === '***' ? 'password' : 'text'"
                  :rules="[rules.required]"
                  :hint="header.value === '***' ? 'Stored; type a new value to replace it' : 'Stored encrypted, never shown again'"
                  persistent-hint
                />
                <v-btn
                  icon="mdi-close"
                  variant="text"
                  size="small"
                  aria-label="Remove header"
                  @click="nodeConfig.config.headers.splice(index, 1)"
                />
              </div>
              <v-btn
                v-if="nodeConfig.config.headers.length < HTTP_MAX_HEADERS"
                variant="text"
                size="small"
                prepend-icon="mdi-plus"
                class="mb-4"
                @click="nodeConfig.config.headers.push({ name: '', value: '' })"
              >
                Add header
              </v-btn>
              <v-textarea
                v-if="nodeConfig.config.method !== 'GET'"
                v-model="nodeConfig.config.body"
                label="Body"
                variant="outlined"
                rows="4"
                :rules="[rules.jsonBody]"
                placeholder="{&quot;text&quot;: &quot;{{device.name}} changed&quot;}"
                :hint="`A body starting with { or [ is sent as JSON, and placeholders inside it are escaped for JSON. ${TEMPLATE_HINT}`"
                persistent-hint
              />
            </div>

            <!-- Run Discovery Action -->
            <div v-if="nodeConfig.actionType === 'run-discovery'">
              <v-combobox
                v-model="nodeConfig.config.subnets"
                label="Subnets"
                :items="localSubnets"
                variant="outlined"
                multiple
                chips
                closable-chips
                :rules="[rules.subnets]"
                placeholder="192.168.0.0/24"
                :hint="hostNetwork
                  ? 'CIDR, /16 to /32. Leave empty for the NetHelper host\'s own subnets.'
                  : 'CIDR, /16 to /32. Required: NetHelper runs in Docker\'s bridge network and can\'t see the host\'s own subnets.'"
                persistent-hint
                class="mb-2"
              />
              <p class="text-body-2 text-medium-emphasis">
                Starts a scan and moves on; results appear on the Discovery page. One scan runs at a time:
                while one is running the step reports that and starts nothing. Put it after the trigger, not
                after a per-device step, or each device's run tries to start one.
              </p>
            </div>

            <!-- Carry Out Proposals: what an AI step proposed, after a person approved it -->
            <div v-if="nodeConfig.actionType === 'ai-carry-out'">
              <v-alert type="info" variant="tonal" density="compact" class="mb-4">
                Runs the actions an earlier AI step proposed. It must sit on the approved (green) output
                of a User Approval step that comes after that AI step, on every path; NetHelper refuses
                to save it anywhere else. The approval's question lists what will run; to choose where, put
                <code v-text="'{{steps.' + (nodeConfig.config.step || 'name') + '.proposals}}'" /> in it.
              </v-alert>
              <v-combobox
                v-model="nodeConfig.config.step"
                label="AI step's answer name"
                :items="proposingStepKeys"
                variant="outlined"
                :rules="[rules.required]"
                :hint="proposingStepKeys.length ? 'An AI step whose “May propose” lists actions' : 'Set “May propose” on an AI step first'"
                persistent-hint
                class="mb-4"
              />
              <v-select
                v-model="nodeConfig.config.actions"
                label="Only these actions (optional)"
                :items="AI_ACTIONS"
                item-title="title"
                item-value="value"
                variant="outlined"
                multiple
                chips
                closable-chips
                hint="Empty: every action the AI step may propose"
                persistent-hint
              />
            </div>

            <!-- AI Analyze / AI Investigate Actions: the model answers; later steps use the answer -->
            <div v-if="isAiStep">
              <v-alert v-if="nodeConfig.actionType === 'ai-analyze'" type="info" variant="tonal" density="compact" class="mb-4">
                Sends the data you pick to the model set up in Settings → AI and keeps its answer
                (summary, severity, label, findings) for later steps. The model takes no action:
                use the answer in a message as <code v-text="'{{steps.' + (nodeConfig.config.outputKey || 'name') + '.summary}}'" />
                or branch on it with a Step Output condition.
              </v-alert>
              <v-alert v-else type="info" variant="tonal" density="compact" class="mb-4">
                The model looks into your question itself, with NetHelper's read-only tools (the data classes
                and devices Settings → AI allows), for a few rounds within the limits below, then writes a
                report and the same answer as AI Analyze. It takes no action: use
                <code v-text="'{{steps.' + (nodeConfig.config.outputKey || 'name') + '.report}}'" /> or
                <code v-text="'.summary'" /> in a message, or branch with a Step Output condition.
              </v-alert>
              <v-text-field
                v-model="nodeConfig.config.outputKey"
                label="Answer name"
                variant="outlined"
                :rules="[rules.required, rules.outputKey]"
                hint="How later steps refer to the answer, e.g. triage"
                persistent-hint
                class="mb-4"
              />
              <v-textarea
                v-model="nodeConfig.config.prompt"
                label="What should the model work out?"
                variant="outlined"
                rows="4"
                auto-grow
                :counter="AI_ANALYSIS.MAX_PROMPT_CHARS"
                :rules="[rules.required, rules.promptLength]"
                :placeholder="nodeConfig.actionType === 'ai-analyze'
                  ? 'Explain the most likely cause of this alert and what to check first.'
                  : 'Find out why this device went offline: check its uplink, its neighbors and what changed just before.'"
              />
              <v-select
                v-if="nodeConfig.actionType === 'ai-analyze'"
                v-model="nodeConfig.config.context"
                label="Data to send"
                :items="AI_CONTEXT_SECTIONS"
                item-title="title"
                item-value="value"
                variant="outlined"
                multiple
                chips
                closable-chips
                :rules="[rules.someContext]"
                hint="Read with the data classes and device scope set in Settings → AI; a section they don't allow is left out and noted in the run."
                persistent-hint
                class="mb-4"
              >
                <template #item="{ props: itemProps, item }">
                  <v-list-item v-bind="itemProps" :subtitle="item.raw.hint" />
                </template>
              </v-select>
              <v-select
                v-if="nodeConfig.actionType === 'ai-analyze' && (nodeConfig.config.context || []).includes('history')"
                v-model="nodeConfig.config.historyRange"
                label="History window"
                :items="AI_HISTORY_RANGES"
                variant="outlined"
              />
              <v-combobox
                v-model="nodeConfig.config.labels"
                label="Labels the model picks from (optional)"
                variant="outlined"
                multiple
                chips
                closable-chips
                :rules="[rules.labels]"
                hint="e.g. hardware, upstream, config, unknown. The answer's label is one of these, for a Step Output condition."
                persistent-hint
                class="mb-4"
              />
              <div class="d-flex flex-wrap ga-2">
                <v-select
                  v-model="nodeConfig.config.maxSeverity"
                  label="Highest severity it may give"
                  :items="ALERT_SEVERITIES"
                  item-title="title"
                  item-value="value"
                  variant="outlined"
                  class="ai-field"
                />
                <v-select
                  v-model="nodeConfig.config.modelTier"
                  label="Model"
                  :items="AI_MODEL_TIERS"
                  variant="outlined"
                  class="ai-field"
                />
                <v-text-field
                  v-model.number="nodeConfig.config.cooldownMinutes"
                  label="Cooldown (minutes)"
                  type="number"
                  min="0"
                  :max="AI_ANALYSIS.MAX_COOLDOWN_MINUTES"
                  variant="outlined"
                  :rules="[rules.cooldown]"
                  hint="Per device: a run within this time is held back, not sent again"
                  persistent-hint
                  class="ai-field"
                />
              </div>
              <v-select
                v-model="nodeConfig.config.proposals"
                label="May propose (optional)"
                :items="AI_ACTIONS"
                item-title="title"
                item-value="value"
                variant="outlined"
                multiple
                chips
                closable-chips
                :hint="`Up to ${AI_MAX_PROPOSALS} of these, in {{steps.${nodeConfig.config.outputKey || 'name'}.proposals}}. Nothing runs until a Carry Out Proposals step after a User Approval`"
                persistent-hint
                class="mt-2"
              />
              <div v-if="nodeConfig.actionType === 'ai-investigate'" class="d-flex flex-wrap ga-2 mt-2">
                <v-text-field
                  v-model.number="nodeConfig.config.maxTurns"
                  label="Rounds of tool calls"
                  type="number"
                  :min="AI_INVESTIGATION.TURNS[0]"
                  :max="AI_INVESTIGATION.TURNS[1]"
                  variant="outlined"
                  :rules="[rules.range(AI_INVESTIGATION.TURNS)]"
                  :hint="`Up to ${AI_INVESTIGATION.MAX_CALLS_PER_TURN} tools a round`"
                  persistent-hint
                  class="ai-field"
                />
                <v-text-field
                  v-model.number="nodeConfig.config.maxRunTokens"
                  label="Token budget for the run"
                  type="number"
                  :min="AI_INVESTIGATION.RUN_TOKENS[0]"
                  :max="AI_INVESTIGATION.RUN_TOKENS[1]"
                  variant="outlined"
                  :rules="[rules.range(AI_INVESTIGATION.RUN_TOKENS)]"
                  hint="Input and output, every call; the report is asked for at 80%"
                  persistent-hint
                  class="ai-field"
                />
                <v-text-field
                  v-model.number="nodeConfig.config.timeoutMinutes"
                  label="Time limit (minutes)"
                  type="number"
                  :min="AI_INVESTIGATION.TIMEOUT_MINUTES[0]"
                  :max="AI_INVESTIGATION.TIMEOUT_MINUTES[1]"
                  variant="outlined"
                  :rules="[rules.range(AI_INVESTIGATION.TIMEOUT_MINUTES)]"
                  hint="The report is asked for at 80%"
                  persistent-hint
                  class="ai-field"
                />
              </div>
            </div>
          </div>
          
          <!-- Notification Node Configuration -->
          <div v-if="node?.type === 'notification'">
            <v-select
              v-model="nodeConfig.notificationType"
              label="Notification Type"
              :items="notificationTypes"
              variant="outlined"
              required
              :rules="[rules.required]"
              @update:model-value="onNotificationTypeChange"
            />
            
            <!-- Notification Channel -->
            <div v-if="nodeConfig.notificationType === 'channel'">
              <v-select
                v-model="nodeConfig.config.channelId"
                label="Channel"
                :items="notificationChannels"
                item-title="name"
                item-value="id"
                variant="outlined"
                :rules="[rules.required]"
                :hint="channelHint"
                persistent-hint
                class="mb-4"
              >
                <template #item="{ props: itemProps, item }">
                  <v-list-item
                    v-bind="itemProps"
                    :subtitle="`${NOTIFICATION_CHANNEL_TYPES[item.raw.type] || item.raw.type}${item.raw.enabled ? '' : ' · switched off'}`"
                  />
                </template>
              </v-select>
            </div>

            <!-- Email Notification -->
            <div v-if="nodeConfig.notificationType === 'email'">
              <v-alert v-if="emailConfigured === false" type="warning" variant="tonal" density="compact" class="mb-4">
                Email isn't set up yet, so this step will fail until an admin sets up the mail server (Settings → Notifications → Email server).
              </v-alert>
              <v-combobox
                v-model="nodeConfig.config.recipients"
                label="Recipients"
                variant="outlined"
                multiple
                chips
                closable-chips
                :rules="[rules.recipients]"
                placeholder="noc@example.com"
                class="mb-2"
              />
            </div>

            <!-- Message (both runnable notification steps) -->
            <div v-if="['channel', 'email'].includes(nodeConfig.notificationType)">
              <v-text-field
                v-model="nodeConfig.config.subject"
                label="Subject"
                variant="outlined"
                placeholder="{{automation.name}}: {{device.name}}"
                hint="Empty: the automation's name and the device"
                persistent-hint
                class="mb-4"
              />
              <v-textarea
                v-model="nodeConfig.config.message"
                label="Message"
                variant="outlined"
                rows="3"
                :hint="`Empty: what happened (alert, config change or run) and a link to it. Placeholders: ${TEMPLATE_HINT}`"
                persistent-hint
              />
            </div>
          </div>
          
          <!-- Common Settings -->
          <v-divider class="my-6"></v-divider>
          
          <h3 class="text-h6 mb-4">General Settings</h3>
          
          <v-text-field
            v-model="nodeConfig.label"
            label="Node Label"
            variant="outlined"
            placeholder="Custom label for this node"
          />
          
          <v-textarea
            v-model="nodeConfig.description"
            label="Description"
            variant="outlined"
            rows="2"
            placeholder="Describe what this node does"
          />
          
          <v-checkbox
            v-model="nodeConfig.enabled"
            label="Enable this node"
          />
          
          <v-checkbox
            v-if="['action', 'notification'].includes(node?.type)"
            v-model="nodeConfig.config.continueOnError"
            label="Continue to the next steps if this one fails"
            hide-details
          />
        </v-form>
      </v-card-text>
      
      <v-divider></v-divider>
      
      <v-card-actions class="px-6 py-4">
        <v-btn 
          variant="outlined"
          @click="handleCancel"
        >
          Cancel
        </v-btn>
        
        <v-spacer></v-spacer>
        
        <v-btn 
          color="primary"
          variant="flat"
          prepend-icon="mdi-content-save"
          :disabled="!formValid"
          :loading="saving"
          @click="handleSave"
        >
          Save
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup>
import { ref, computed, watch, nextTick, onMounted } from 'vue'
import { useDevicesStore } from '@/stores/devices'
import api from '@/services/api'
import deviceService from '@/services/device.service'
import { CronExpressionParser } from 'cron-parser'
import { ALERT_RULE_LABELS, ALERT_SEVERITIES } from '@/models/alerts'
import {
  isRunnable,
  DEVICE_PROPERTY_OPTIONS,
  DEVICE_PROPERTY_OPERATORS,
  ALERT_SEVERITY_OPERATORS,
  ALERT_TRIGGER_EVENTS,
  CONFIG_CHANGE_KINDS,
  TEMPLATE_HINT,
  HTTP_METHODS,
  HTTP_MAX_HEADERS,
  WEEKDAYS,
  NOTIFICATION_CHANNEL_TYPES,
  APPROVAL,
  APPROVAL_ROLES,
  APPROVAL_WAITS
} from '@/models/automation-nodes'
import {
  AI_ANALYSIS,
  AI_INVESTIGATION,
  AI_STEP_TYPES,
  AI_CONTEXT_SECTIONS,
  AI_HISTORY_RANGES,
  AI_MODEL_TIERS,
  OUTPUT_KEY_PATTERN,
  STEP_OUTPUT_FIELDS,
  AI_ACTIONS,
  AI_MAX_PROPOSALS,
  RANKED_OPERATORS,
  TEXT_OPERATORS
} from '@/models/ai'

const props = defineProps({
  modelValue: {
    type: Boolean,
    default: false
  },
  node: {
    type: Object,
    default: null
  },
  // Every node in the workflow (for the Clear Alert key suggestions)
  nodes: {
    type: Array,
    default: () => []
  }
})

const emit = defineEmits(['update:modelValue', 'save'])

// Component state
const form = ref(null)
const formValid = ref(false)
const saving = ref(false)
const nodeConfig = ref({})

// Computed properties
const show = computed({
  get: () => props.modelValue,
  set: (value) => emit('update:modelValue', value)
})

const nodeTypeLabel = computed(() => {
  const labels = {
    trigger: 'Trigger',
    condition: 'Condition',
    action: 'Action',
    notification: 'Notification'
  }
  return labels[props.node?.type] || 'Node'
})

const nodeTypeIcon = computed(() => {
  const icons = {
    trigger: 'mdi-play',
    condition: 'mdi-help-rhombus',
    action: 'mdi-cog',
    notification: 'mdi-bell'
  }
  return icons[props.node?.type] || 'mdi-circle'
})

const nodeTypeColor = computed(() => {
  const colors = {
    trigger: 'success',
    condition: 'warning',
    action: 'primary',
    notification: 'purple'
  }
  return colors[props.node?.type] || 'grey'
})

// Form data options
// Subtypes the engine can't run yet stay selectable (a draft can be saved) but say so.
const markRunnable = (kind, items) => items.map((item) => (
  isRunnable(kind, item.value) ? item : { ...item, title: `${item.title} (not runnable yet)` }
))

const triggerTypes = markRunnable('trigger', [
  { title: 'Alert', value: 'alert' },
  { title: 'Configuration Change', value: 'config-change' },
  { title: 'Device Status Change', value: 'device-status' },
  { title: 'Scheduled Event', value: 'schedule' },
  { title: 'Threshold Alert', value: 'threshold' },
  { title: 'Webhook Trigger', value: 'webhook' },
  { title: 'Manual Trigger', value: 'manual' }
])

const conditionTypes = markRunnable('condition', [
  { title: 'Device Property', value: 'device-property' },
  { title: 'Alert Severity', value: 'alert-severity' },
  { title: 'Time Window', value: 'time-window' },
  { title: 'Step Output (AI answer)', value: 'step-output' },
  { title: 'User Approval', value: 'user-approval' },
  { title: 'Custom Script', value: 'custom-script' },
  { title: 'Device Count', value: 'device-count' }
])

const actionTypes = markRunnable('action', [
  { title: 'Raise Alert', value: 'raise-alert' },
  { title: 'Clear Alert', value: 'clear-alert' },
  { title: 'Acknowledge Alert', value: 'acknowledge-alert' },
  { title: 'Reboot Device', value: 'device-reboot' },
  { title: 'Configure Device', value: 'device-config' },
  { title: 'Send Command', value: 'send-command' },
  { title: 'Update Firmware', value: 'update-firmware' },
  { title: 'Create Backup', value: 'create-backup' },
  { title: 'Generate Report', value: 'generate-report' },
  { title: 'Run Script', value: 'run-script' },
  { title: 'HTTP Request', value: 'http-request' },
  { title: 'AI Analyze', value: 'ai-analyze' },
  { title: 'AI Investigate', value: 'ai-investigate' },
  { title: 'Carry Out Proposals (AI)', value: 'ai-carry-out' }
])

// Slack, Teams and webhooks go through a Notification Channel. The old
// subtypes stay listed only so a workflow saved with one still shows it.
const LEGACY_NOTIFICATIONS = [
  { title: 'Slack', value: 'slack' },
  { title: 'Teams', value: 'teams' },
  { title: 'Webhook', value: 'webhook' },
  { title: 'Dashboard Alert', value: 'dashboard' },
  { title: 'Log Entry', value: 'log' }
]
const notificationTypes = computed(() => markRunnable('notification', [
  { title: 'Notification Channel (Slack, Teams, webhook, email)', value: 'channel' },
  { title: 'Email', value: 'email' },
  { title: 'SMS', value: 'sms' },
  ...LEGACY_NOTIFICATIONS.filter((item) => item.value === props.node?.data?.notificationType)
]))

// Automations never trigger on their own alerts (no loops).
const alertRuleItems = Object.entries(ALERT_RULE_LABELS)
  .filter(([value]) => value !== 'automation.raised')
  .map(([value, title]) => ({ value, title }))

const isAiStep = computed(() => AI_STEP_TYPES.includes(nodeConfig.value.actionType))

// Answer names of this workflow's AI steps (for Step Output conditions)
const aiStepKeys = computed(() => [...new Set(props.nodes
  .filter((n) => AI_STEP_TYPES.includes(n.data?.actionType) && n.data.config?.outputKey)
  .map((n) => n.data.config.outputKey))])

// AI steps that may propose actions (for Carry Out Proposals)
const proposingStepKeys = computed(() => [...new Set(props.nodes
  .filter((n) => AI_STEP_TYPES.includes(n.data?.actionType) && n.data.config?.outputKey && n.data.config?.proposals?.length)
  .map((n) => n.data.config.outputKey))])

const stepOutputField = computed(() => STEP_OUTPUT_FIELDS.find((f) => f.value === nodeConfig.value.config?.field))

// A ranked field (severity, confidence) takes a value from its list and a rank operator
function onStepFieldChange() {
  const config = nodeConfig.value.config
  const ranked = stepOutputField.value?.ranked
  if (ranked && !ranked.includes(config.value)) config.value = ranked[1] ?? ranked[0]
  const number = stepOutputField.value?.number
  if (number) {
    if (!/^\d+$/.test(String(config.value ?? ''))) config.value = '1'
    if (!RANKED_OPERATORS.some((o) => o.value === config.operator)) config.operator = '>='
    return
  }
  if (!ranked && typeof config.value !== 'string') config.value = ''
  const operators = ranked ? RANKED_OPERATORS : TEXT_OPERATORS
  if (!operators.some((o) => o.value === config.operator)) config.operator = '='
}

// Keys this workflow's Raise Alert steps use
const raiseKeys = computed(() => [...new Set(props.nodes
  .filter((n) => n.data?.actionType === 'raise-alert' && n.data.config?.key)
  .map((n) => n.data.config.key))])

const deviceGroups = ref([])
async function loadDeviceGroups() {
  try {
    const response = await api.get('/devices/groups')
    deviceGroups.value = response.data?.data || []
  } catch {
    deviceGroups.value = [] // the group filter is optional
  }
}

// Real inventory names for the device pickers (loaded on first open)
const devicesStore = useDevicesStore()
const availableDevices = computed(() => devicesStore.devices.map((d) => d.name).filter(Boolean))
onMounted(() => {
  devicesStore.ensureAllDevices().catch(() => {}) // store records the error
  loadDeviceGroups()
  loadTargetDevices()
  loadNotificationChannels()
  loadLocalSubnets()
})

// Channels from Settings → Notifications (names only; admins manage them there)
const notificationChannels = ref([])
const emailConfigured = ref(null)
async function loadNotificationChannels() {
  try {
    const response = await api.get('/automations/notification-channels')
    notificationChannels.value = response.data?.data || []
    emailConfigured.value = response.data?.emailConfigured ?? null
  } catch {
    notificationChannels.value = []
  }
}
const channelHint = computed(() => {
  if (!notificationChannels.value.length) return 'No channels yet: an admin adds them in Settings → Notifications'
  const picked = notificationChannels.value.find((c) => c.id === nodeConfig.value.config?.channelId)
  if (picked && !picked.enabled) return 'This channel is switched off; the step fails until it is on again'
  return 'Channels are managed in Settings → Notifications (admin)'
})

// The host's own subnets, offered by the Run Discovery step. hostNetwork is
// false in Docker's bridge network, where the step must name its subnets.
const localSubnets = ref([])
const hostNetwork = ref(true)
async function loadLocalSubnets() {
  try {
    const response = await api.get('/discovery/subnets')
    localSubnets.value = (response.data?.data || []).map((s) => s.subnet || s).filter((s) => typeof s === 'string')
    hostNetwork.value = response.data?.hostNetwork !== false
  } catch {
    localSubnets.value = []
  }
}

const statusConditions = [
  { title: 'Goes Online', value: 'online' },
  { title: 'Goes Offline', value: 'offline' },
  { title: 'Warning State', value: 'warning' },
  { title: 'Maintenance Mode', value: 'maintenance' }
]

const availableMetrics = [
  { title: 'CPU Usage', value: 'cpu_usage' },
  { title: 'Memory Usage', value: 'memory_usage' },
  { title: 'Interface Utilization', value: 'interface_util' },
  { title: 'Client Count', value: 'client_count' },
  { title: 'Temperature', value: 'temperature' }
]

const operators = [
  { title: 'Equals', value: '=' },
  { title: 'Greater Than', value: '>' },
  { title: 'Less Than', value: '<' },
  { title: 'Greater or Equal', value: '>=' },
  { title: 'Less or Equal', value: '<=' },
  { title: 'Not Equal', value: '!=' }
]

const timezones = ['UTC', ...(Intl.supportedValuesOf?.('timeZone') || []).filter((tz) => tz !== 'UTC')]

const SCHEDULE_PRESETS = [
  { title: 'Every 15 minutes', value: '*/15 * * * *' },
  { title: 'Hourly', value: '0 * * * *' },
  { title: 'Daily 02:00', value: '0 2 * * *' },
  { title: 'Weekdays 07:00', value: '0 7 * * 1-5' },
  { title: 'Weekly, Sunday 03:00', value: '0 3 * * 0' }
]

// Parsed the way the backend parses it (cron-parser), so what the preview
// accepts is what activation accepts.
const scheduleParse = computed(() => {
  const expression = String(nodeConfig.value.config?.schedule || '').trim()
  if (nodeConfig.value.triggerType !== 'schedule' || !expression) return { error: null, runs: [] }
  const tz = nodeConfig.value.config.timezone || 'UTC'
  try {
    const interval = CronExpressionParser.parse(expression, { tz })
    const fmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: tz })
    return { error: null, runs: interval.take(3).map((d) => fmt.format(d.toDate())) }
  } catch (error) {
    return { error: `Invalid cron expression: ${error.message}`, runs: [] }
  }
})
const scheduleError = computed(() => scheduleParse.value.error)
const nextRuns = computed(() => scheduleParse.value.runs)

// Every device (the devices store holds only one table page)
const targetDevices = ref([])
async function loadTargetDevices() {
  try {
    const response = await deviceService.getDevices()
    targetDevices.value = (response.data || []).map((d) => ({ id: d.id, name: d.name }))
  } catch {
    targetDevices.value = []
  }
}

// Validation rules
const rules = {
  required: value => !!value || 'This field is required',
  number: value => !isNaN(value) || 'Must be a valid number',
  url: value => {
    try {
      new URL(value)
      return true
    } catch {
      return 'Must be a valid URL'
    }
  },
  // Placeholders are filled at run time; check the URL around them.
  templatedUrl: value => {
    try {
      const url = new URL(String(value || '').replace(/\{\{[^}]*\}\}/g, 'x'))
      return ['http:', 'https:'].includes(url.protocol) || 'Must start with https:// or http://'
    } catch {
      return 'Must be a valid URL'
    }
  },
  headerName: value => /^[A-Za-z0-9-]{1,64}$/.test(value || '') || 'Letters, digits and dashes',
  jsonBody: value => {
    const body = String(value || '').trim()
    if (!/^[[{]/.test(body)) return true
    try {
      JSON.parse(body.replace(/\{\{[^}]*\}\}/g, 'x'))
      return true
    } catch {
      return 'Looks like JSON but is not valid JSON'
    }
  },
  recipients: value => {
    const list = (value || []).map((r) => String(r).trim()).filter(Boolean)
    if (!list.length) return 'Add at least one recipient'
    const bad = list.find((r) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r))
    return bad ? `"${bad}" is not an email address` : true
  },
  outputKey: value => OUTPUT_KEY_PATTERN.test(value || '') || 'Lowercase letters, digits and _; starts with a letter',
  promptLength: value => String(value || '').length <= AI_ANALYSIS.MAX_PROMPT_CHARS || `At most ${AI_ANALYSIS.MAX_PROMPT_CHARS} characters`,
  someContext: value => (Array.isArray(value) && value.length > 0) || 'Pick at least one',
  labels: value => {
    const list = (value || []).map((l) => String(l).trim())
    if (list.length > AI_ANALYSIS.MAX_LABELS) return `At most ${AI_ANALYSIS.MAX_LABELS} labels`
    if (list.some((l) => !l || l.length > AI_ANALYSIS.MAX_LABEL_LENGTH)) return `Each at most ${AI_ANALYSIS.MAX_LABEL_LENGTH} characters`
    if (new Set(list.map((l) => l.toLowerCase())).size !== list.length) return 'The labels repeat'
    return true
  },
  // A whole number in [min, max]; empty means the default.
  range: ([min, max]) => value => (value === '' || value == null || (Number.isInteger(Number(value)) && value >= min && value <= max))
    || `A whole number from ${min} to ${max}`,
  wholeNumber: value => /^\d+$/.test(String(value ?? '')) || 'A whole number',
  approvalMessage: value => String(value || '').length <= APPROVAL.MAX_MESSAGE_CHARS || `At most ${APPROVAL.MAX_MESSAGE_CHARS} characters`,
  cooldown: value => (value === '' || value == null || (Number.isInteger(Number(value)) && value >= 0 && value <= AI_ANALYSIS.MAX_COOLDOWN_MINUTES))
    || `0 to ${AI_ANALYSIS.MAX_COOLDOWN_MINUTES}`,
  subnets: value => {
    if (!hostNetwork.value && !(value || []).length) return 'Add at least one subnet'
    const bad = (value || []).find((s) => !/^(\d{1,3}\.){3}\d{1,3}\/(1[6-9]|2\d|3[0-2])$/.test(String(s).trim()))
    return bad ? `"${bad}" is not a CIDR between /16 and /32` : true
  }
}

// Methods
const initializeConfig = () => {
  if (!props.node) return
  
  const nodeData = props.node.data || {}
  
  nodeConfig.value = {
    label: nodeData.label || '',
    description: nodeData.description || '',
    enabled: nodeData.enabled !== false,
    config: nodeData.config || {},
    ...nodeData
  }
  
  // Ensure config object exists (a copy: Cancel must leave the node as it was)
  nodeConfig.value.config = JSON.parse(JSON.stringify(nodeConfig.value.config || {}))
  applyDefaults()
}

// Fields a step's form edits in place need a value before it renders.
function applyDefaults() {
  const config = nodeConfig.value.config
  if (nodeConfig.value.actionType === 'http-request') {
    config.method ||= 'POST'
    if (!Array.isArray(config.headers)) config.headers = [] // older drafts kept a JSON string
  }
  if (nodeConfig.value.conditionType === 'time-window') {
    config.timezone ||= Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  }
  if (AI_STEP_TYPES.includes(nodeConfig.value.actionType)) {
    if (!Array.isArray(config.labels)) config.labels = []
    config.maxSeverity ||= 'warning'
    config.modelTier ||= 'default'
    config.cooldownMinutes ??= AI_ANALYSIS.DEFAULT_COOLDOWN_MINUTES
  }
  if (nodeConfig.value.actionType === 'ai-analyze') {
    if (!Array.isArray(config.context)) config.context = ['device']
    config.historyRange ||= '24h'
  }
  if (nodeConfig.value.actionType === 'ai-investigate') {
    config.maxTurns ??= AI_INVESTIGATION.DEFAULT_TURNS
    config.maxRunTokens ??= AI_INVESTIGATION.DEFAULT_RUN_TOKENS
    config.timeoutMinutes ??= AI_INVESTIGATION.DEFAULT_TIMEOUT_MINUTES
  }
  if (nodeConfig.value.actionType === 'ai-carry-out') {
    if (!Array.isArray(config.actions)) config.actions = []
    if (!config.step && proposingStepKeys.value.length === 1) config.step = proposingStepKeys.value[0]
  }
  if (nodeConfig.value.conditionType === 'user-approval') {
    delete config.approver // the old placeholder form's field
    config.minRole ||= 'operator'
    config.timeoutMinutes ??= APPROVAL.DEFAULT_TIMEOUT_MINUTES
  }
  if (nodeConfig.value.conditionType === 'step-output') {
    config.field ||= 'severity'
    config.operator ||= '>='
    config.value ??= 'warning'
    if (!config.step && aiStepKeys.value.length === 1) config.step = aiStepKeys.value[0]
  }
}

// The channel's name, kept on the node so the canvas can show it.
watch(() => nodeConfig.value.config?.channelId, (id) => {
  const channel = notificationChannels.value.find((c) => c.id === id)
  if (channel && nodeConfig.value.config) nodeConfig.value.config.channelName = channel.name
})

const onTriggerTypeChange = () => {
  nodeConfig.value.config = nodeConfig.value.triggerType === 'schedule'
    ? { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' }
    : {}
}

const onConditionTypeChange = () => {
  nodeConfig.value.config = {}
  applyDefaults()
}

const onActionTypeChange = () => {
  nodeConfig.value.config = {}
  applyDefaults()
}

const onNotificationTypeChange = () => {
  nodeConfig.value.config = {}
}

const handleSave = async () => {
  if (!form.value?.validate()) return
  
  saving.value = true
  
  try {
    const updatedNode = {
      ...props.node,
      data: {
        ...props.node.data,
        ...nodeConfig.value
      }
    }
    
    emit('save', updatedNode)
    show.value = false
    
  } catch (error) {
    console.error('Failed to save node configuration:', error)
  } finally {
    saving.value = false
  }
}

const handleCancel = () => {
  show.value = false
  initializeConfig() // Reset to original values
}

// Watchers
watch(() => props.node, () => {
  if (props.node) {
    initializeConfig()
  }
}, { immediate: true, deep: true })

watch(() => props.modelValue, async (newValue) => {
  if (newValue && props.node) {
    await nextTick()
    initializeConfig()
  }
})
</script>

<style scoped>
.v-dialog > .v-card {
  overflow-y: auto;
}

.http-method {
  max-width: 140px;
}

.http-header-name {
  max-width: 220px;
}

.ai-field {
  min-width: 180px;
  flex: 1 1 180px;
}

@media (max-width: 599.98px) {
  .http-method,
  .http-header-name {
    max-width: none;
    flex-basis: 100%;
  }
}
</style>