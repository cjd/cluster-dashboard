export type UserRole = "admin" | "viewer";

export interface UserContext {
  user: string;
  role: UserRole;
}

export type Severity = "critical" | "warning" | "info";

export type Domain =
  | "kubernetes"
  | "homeassistant"
  | "storage"
  | "network"
  | "system"
  | "backups";

export type CollectorStatus = "ok" | "degraded" | "down";

export interface CollectorHealth {
  name: string;
  domain: Domain;
  status: CollectorStatus;
  lastSuccessAt: string | null;
  lastError: string | null;
  durationMs: number | null;
}

export type ActionHintType =
  | "k8s.pod.delete"
  | "k8s.workload.restart"
  | "k8s.cronjob.trigger"
  | "k8s.node.cordon"
  | "k8s.node.uncordon"
  | "argocd.app.sync"
  | "argocd.app.refresh"
  | "longhorn.volume.salvage"
  | "longhorn.volume.rebuild"
  | "ha.integration.reload"
  | "ha.yaml.reload"
  | "ha.core.restart"
  | "ha.entity.ignore";

export interface ActionHint {
  type: ActionHintType;
  label: string;
  target: Record<string, string>;
  dangerous?: boolean;
}

export interface GroupedIssueChild {
  id: string;
  title: string;
  source: string;
  severity: Severity;
  detail?: string;
}

export type IssueLogFilter = "errors" | "backup" | "mariadb-backup" | "ddns";

export interface IssueLogQuery {
  type: "pod" | "systemd" | "ha";
  namespace?: string;
  pod?: string;
  container?: string;
  host?: string;
  unit?: string;
  filter?: IssueLogFilter;
  minutes?: number;
}

export interface Issue {
  id: string;
  severity: Severity;
  domain: Domain;
  source: string;
  title: string;
  detail: string;
  metric?: string;
  firstSeen: string;
  lastSeen: string;
  deepLink?: string;
  logQuery?: IssueLogQuery;
  snoozedUntil?: string;
  acknowledged?: boolean;
  actionHint?: ActionHint;
  groupedChildren?: GroupedIssueChild[];
  suppressedCount?: number;
}

export interface NodeSparkPoint {
  ts: string;
  cpuPct: number;
  memPct: number;
  tempC: number | null;
}

export interface NodeConditionSummary {
  type: string;
  status: string;
  reason?: string;
  message?: string;
}

export interface NodeSummary {
  name: string;
  roles: string[];
  isRemote: boolean;
  ip: string;
  ready: boolean;
  unschedulable: boolean;
  conditions: NodeConditionSummary[];
  podCount: number;
  cpuCores?: number;
  cpuPct: number;
  iowaitPct?: number;
  memPct: number;
  memUsedGiB: number;
  memTotalGiB: number;
  swapPct: number;
  swapUsedGiB?: number;
  swapTotalGiB?: number;
  diskPct: number;
  diskUsedGiB: number;
  diskTotalGiB: number;
  tempC: number | null;
  load1: number;
  load5: number;
  netRxMbps: number;
  netTxMbps: number;
  netDropsPerMin?: number;
  netErrorsPerMin?: number;
  wgLastHandshakeAgeSec?: number | null;
  uptimeSec: number | null;
  kubeletVersion?: string;
  history: NodeSparkPoint[];
}

export interface PodContainerSummary {
  name: string;
  ready: boolean;
  restarts: number;
  state: string;
  reason?: string;
  lastTerminationReason?: string;
  lastRestartAt?: string | null;
}

export interface PodSummary {
  namespace: string;
  name: string;
  nodeName: string;
  phase: string;
  readyContainers: number;
  totalContainers: number;
  restarts: number;
  recentRestarts1h?: number;
  lastRestartAt?: string | null;
  reason?: string;
  startedAt: string | null;
  cpuMillicores: number;
  memMiB: number;
  cpuLimitMillicores: number | null;
  memLimitMiB: number | null;
  cpuLimitedUsageMillicores?: number | null;
  memLimitedUsageMiB?: number | null;
  memLimitPct: number | null;
  cpuLimitPct: number | null;
  volsyncStatus?: "healthy" | "restarting" | "error" | "missing";
  containers: PodContainerSummary[];
}

export interface WorkloadSummary {
  kind: "Deployment" | "StatefulSet" | "DaemonSet";
  namespace: string;
  name: string;
  desired: number;
  ready: number;
  available: number;
  updated: number;
  healthy: boolean;
}

export interface CronJobSummary {
  namespace: string;
  name: string;
  schedule: string;
  suspend: boolean;
  active: number;
  lastScheduleAt: string | null;
  lastSuccessfulAt: string | null;
  lastRunStatus: "succeeded" | "failed" | "running" | "unknown";
}

export interface K8sEventItem {
  id: string;
  namespace: string;
  involvedKind: string;
  involvedName: string;
  type: "Normal" | "Warning";
  reason: string;
  message: string;
  count: number;
  lastSeen: string;
}

export interface ArgoAppSummary {
  name: string;
  namespace: string;
  syncStatus: string;
  healthStatus: string;
  outOfSyncSince: string | null;
  revision?: string;
  message?: string;
}

export interface CertSummary {
  namespace: string;
  name: string;
  ready: boolean;
  notAfter: string | null;
  daysRemaining: number | null;
  dnsNames: string[];
}

export interface PvcSummary {
  namespace: string;
  name: string;
  phase: string;
  storageClass?: string;
  capacity?: string;
  usedPct?: number;
  createdAt: string | null;
}

export interface LonghornVolumeSummary {
  name: string;
  namespace: string;
  pvcName?: string;
  pvcNamespace?: string;
  state: string;
  robustness: string;
  sizeBytes: number;
  actualSizeBytes: number;
  fsUsedBytes?: number;
  fsCapacityBytes?: number;
  replicasHealthy: number;
  replicasTotal: number;
  nodeId?: string;
  rebuildProgress?: number;
}

export interface LonghornNodeDiskSummary {
  node: string;
  diskName: string;
  diskPath: string;
  ready: boolean;
  schedulable: boolean;
  availableBytes: number;
  maximumBytes: number;
  scheduledBytes: number;
  availablePct: number;
}

export interface ZfsPoolSummary {
  host: string;
  pool: string;
  state: string;
  healthy: boolean;
  arcHitPct: number | null;
  arcSizeBytes: number | null;
  errors: number;
}

export interface UpsSummary {
  name: string;
  model: string;
  online: boolean;
  status: string;
  onBattery: boolean;
  lowBattery: boolean;
  replaceBattery: boolean;
  chargePct: number | null;
  loadPct: number | null;
  runtimeSec: number | null;
  inputVoltage: number | null;
}

export interface ScrutinyDriveSummary {
  wwn: string;
  hostId: string;
  deviceName: string;
  model: string;
  serial: string;
  protocol: string;
  capacityBytes: number;
  tempC: number | null;
  status: "passed" | "warn" | "failed" | "unknown";
  smartStatus: string;
  powerOnHours: number | null;
  updatedAt: string | null;
  archived?: boolean;
  stale?: boolean;
}

export interface BackupSummary {
  name: string;
  kind: "cronjob" | "volsync-sidecar" | "volsync-remote";
  namespace: string;
  target: string;
  status: "healthy" | "warning" | "failed" | "running";
  lastRunAt: string | null;
  detail: string;
}

export interface HaEntityItem {
  entityId: string;
  friendlyName: string;
  state: string;
  domain: string;
  integration?: string;
  lastChanged: string;
  ignored: boolean;
}

export interface HaIntegrationItem {
  entryId: string;
  domain: string;
  title: string;
  state: string;
  reason?: string;
}

export interface HaRepairItem {
  domain: string;
  issueId: string;
  severity: "warning" | "error" | "critical";
  translationKey?: string;
  created?: string;
  ignored?: boolean;
  detail?: string;
}

export interface HaSystemLogItem {
  timestamp: string;
  level: "ERROR" | "WARNING" | "CRITICAL";
  name: string;
  message: string;
  count: number;
}

export interface HaBatteryItem {
  entityId: string;
  friendlyName: string;
  levelPct: number;
  lastChanged: string;
}

export interface HaEnergyTelemetry {
  solarW: number | null;
  batteryW: number | null;
  batterySocPct: number | null;
  gridW: number | null;
  houseW: number | null;
  circuits: {
    lightsW: number | null;
    powerpointsW: number | null;
    acW: number | null;
    ovenW: number | null;
  };
  updatedAt: string | null;
}

export interface HaStaleSensorItem {
  entityId: string;
  friendlyName: string;
  state: string;
  lastUpdated: string;
  staleMinutes: number;
}

export interface HomeAssistantState {
  connected: boolean;
  version: string | null;
  totalEntities: number;
  onlineEntities: number;
  unavailableEntities: HaEntityItem[];
  staleSensors?: HaStaleSensorItem[];
  integrations: HaIntegrationItem[];
  failedIntegrations: HaIntegrationItem[];
  repairs: HaRepairItem[];
  systemLogs: HaSystemLogItem[];
  lowBatteries: HaBatteryItem[];
  energy: HaEnergyTelemetry;
}

export interface FrigateCameraStatus {
  name: string;
  fps: number;
  detectionFps: number;
  processFps: number;
  skippedFps?: number;
  reconnects1h?: number;
  stalls1h?: number;
  connectionQuality?: string;
  capturePid: number | null;
  offline: boolean;
}

export interface HaEcosystemState {
  frigate: {
    online: boolean;
    coralInferenceMs: number | null;
    coralTempC?: number | null;
    hasCoralDetector?: boolean;
    detectorNames?: string[];
    recordingsPct?: number | null;
    recordingsFreeGiB?: number | null;
    shmPct?: number | null;
    shmFreeMiB?: number | null;
    memPct: number | null;
    memUsedMiB: number | null;
    memLimitMiB: number | null;
    cameras: FrigateCameraStatus[];
  };
  esphome: {
    online: boolean;
    devicesTotal: number;
    devicesOnline: number;
    devicesOffline: string[];
    updatesAvailable: number;
    buildersReady: number;
    buildersTotal: number;
  };
  zigbee2mqtt: {
    online: boolean;
    bridgeState: string;
    devicesTotal: number;
    devicesOffline: string[];
    lowLqiDevices?: Array<{ name: string; lqi: number }>;
  };
  mqtt: {
    online: boolean;
    clientsConnected: number | null;
    messagesRatePerSec: number | null;
  };
  mariadb: {
    online: boolean;
    connections: number | null;
    threadsRunning: number | null;
    backupSidecarHealthy: boolean;
    lastBackupAt: string | null;
  };
}

export interface TraefikRouterStat {
  router: string;
  requests?: number;
  rps: number;
  error4xxPct?: number;
  error5xxPct: number;
  p95Ms: number;
}

export interface CrowdSecDecision {
  id: number;
  origin: string;
  type: string;
  value: string;
  scenario: string;
  duration: string;
}

export interface UnifiApStat {
  name: string;
  clients: number;
  uplinkUp: boolean;
  maxChannelUtilPct: number | null;
  txRetryPct: number | null;
  worstBand?: string;
}

export interface CoreDnsState {
  online: boolean;
  qps: number;
  servfailCount5m: number;
  servfailPct: number;
  nxdomainPct: number;
  p95Ms: number;
  panics15m: number;
  forwardBroken15m: number;
  healthFailures15m: number;
}

export interface SyntheticProbeSummary {
  id: string;
  name: string;
  target: string;
  kind: "http" | "tcp";
  ok: boolean;
  latencyMs: number | null;
  statusCode?: number | null;
  detail?: string;
  checkedAt: string;
  consecutiveFailures: number;
}

export interface NetAlertXState {
  online: boolean;
  metricsAvailable: boolean;
  connectedDevices: number;
  offlineDevices: number;
  downDevices: number;
  newDevices: number;
}

export interface NetworkState {
  unifi: {
    online: boolean;
    apsOnline: number;
    apsTotal: number;
    switchesOnline: number;
    switchesTotal: number;
    clientsTotal: number;
    wanRxMbps: number;
    wanTxMbps: number;
    wanLatencyMs: number | null;
    aps?: UnifiApStat[];
    clientDropPct?: number | null;
  };
  traefik: {
    online: boolean;
    totalRequests?: number;
    totalRps: number;
    error5xxPct: number;
    p95Ms: number;
    routers: TraefikRouterStat[];
  };
  crowdsec: {
    online: boolean;
    activeBans: number;
    newBans15m?: number;
    topScenarios: { scenario: string; count: number }[];
    recentDecisions: CrowdSecDecision[];
  };
  coredns?: CoreDnsState;
  probes?: SyntheticProbeSummary[];
  netalertx?: NetAlertXState;
}

export interface LokiErrorBucket {
  source: string;
  namespace?: string;
  container?: string;
  kind: "pod" | "systemd";
  host?: string;
  count15m: number;
  sampleLine?: string;
}

export interface LokiErrorSummary {
  online: boolean;
  totalErrors15m: number;
  podErrors: LokiErrorBucket[];
  systemdErrors: LokiErrorBucket[];
  backupErrors?: LokiErrorBucket[];
  ddnsErrors?: LokiErrorBucket[];
}

export interface LiveEventItem {
  id: string;
  ts: string;
  severity: Severity;
  domain: Domain;
  source: string;
  message: string;
  logQuery?: {
    type: "pod" | "systemd" | "ha";
    namespace?: string;
    pod?: string;
    container?: string;
    host?: string;
    unit?: string;
  };
}

export interface DeepLinks {
  headlamp: string;
  grafana: string;
  grafanaLokiUid?: string;
  grafanaSystemStatsPath?: string;
  grafanaTraefikPath?: string;
  argocd: string;
  longhorn: string;
  scrutiny: string;
  homeassistant: string;
  frigate: string;
  esphome: string;
  zigbee2mqtt: string;
  traefik: string;
  unifi: string;
}

export interface DashboardSnapshot {
  generatedAt: string;
  mockMode: boolean;
  overallStatus: "nominal" | "degraded" | "critical";
  collectors: CollectorHealth[];
  issues: Issue[];
  snoozedIssues: Issue[];
  nodes: NodeSummary[];
  kubernetes: {
    pods: PodSummary[];
    workloads: WorkloadSummary[];
    cronJobs: CronJobSummary[];
    events: K8sEventItem[];
    argoApps: ArgoAppSummary[];
    certs: CertSummary[];
    pvcs?: PvcSummary[];
  };
  storage: {
    longhornVolumes: LonghornVolumeSummary[];
    longhornNodeDisks?: LonghornNodeDiskSummary[];
    longhornCapacityPct: number | null;
    longhornUsedBytes: number;
    longhornTotalBytes: number;
    scrutinyDrives: ScrutinyDriveSummary[];
    backups: BackupSummary[];
    zfsPools?: ZfsPoolSummary[];
  };
  ups?: UpsSummary[];
  homeAssistant: HomeAssistantState;
  haEcosystem: HaEcosystemState;
  network: NetworkState;
  loki: LokiErrorSummary;
  liveEvents: LiveEventItem[];
  deepLinks: DeepLinks;
}

export interface SnoozeRecord {
  issueId: string;
  snoozedUntil: string;
  reason: string | null;
  createdBy: string;
  createdAt: string;
}

export interface HaIgnoreRecord {
  pattern: string;
  createdBy: string;
  createdAt: string;
  note: string | null;
}

export interface AuditLogEntry {
  id: number;
  timestamp: string;
  user: string;
  action: string;
  target: string;
  status: "success" | "failed";
  details: string;
}

export interface IssueHistoryRecord {
  id: number;
  issueId: string;
  severity: Severity;
  domain: Domain;
  source: string;
  title: string;
  detail: string;
  firstSeen: string;
  lastSeen: string;
  resolvedAt: string | null;
}

export interface ActionResult {
  ok: boolean;
  action: string;
  target: string;
  message: string;
  auditId?: number;
}

export interface HistoryPoint {
  ts: string;
  value: number;
}

export interface HistorySeries {
  node: string;
  cpu: HistoryPoint[];
  mem: HistoryPoint[];
  temp: HistoryPoint[];
}

export interface HistoryResponse {
  range: "1h" | "6h" | "24h";
  series: HistorySeries[];
  traefikRps: HistoryPoint[];
}

export interface LogLine {
  ts: string;
  line: string;
  level?: string;
}

export interface LogsResponse {
  type: "pod" | "systemd" | "ha";
  target: string;
  lines: LogLine[];
}
