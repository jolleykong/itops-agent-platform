import {
  LayoutDashboard,
  Monitor,
  Server,
  Network,
  Router,
  Radio,
  Globe,
  Database,
  Key,
  Terminal,
  MonitorPlay,
  Container,
  Box,
  Activity,
  HardDrive,
  Image as ImageIcon,
  Cpu,
  Layers,
  Camera,
  Package,
  DollarSign,
  TrendingUp,
  Building2,
  LayoutGrid,
  Zap,
  Bot,
  Wrench,
  GitBranch,
  Cog,
  Play,
  ShieldCheck,
  FileCode,
  Clock,
  FileText,
  AlertTriangle,
  Bell,
  Link2,
  Shield,
  Search,
  Brain,
  Lightbulb,
  ListChecks,
  Workflow,
  BarChart3,
  BookMarked,
  BookOpen,
  MessageSquare,
  Users,
  FlaskConical,
  Settings,
  Home,
  ServerCog,
  Code2,
  LineChart as LineChartIcon,
  FileSearch,
  Archive,
  SlidersHorizontal,
  Gauge,
  Waypoints,
  type LucideIcon,
} from "lucide-react";

export type NavScope = 'platform' | 'tenant' | 'business';

export type NavItem = {
  /** i18n key（默认名称）；label 有值时优先显示 label */
  name: string;
  href: string;
  icon: LucideIcon;
  /** 用户在「系统设置 → 菜单布局」里自定义的名称 */
  label?: string;
  /** 域归属：platform=平台管理，tenant=租户设置，business=业务域 */
  scope?: NavScope;
  /** 访问所需能力；缺省 = 登录且域可见即可 */
  capability?: string;
  /** 写操作能力（前端按钮禁用展示用；后端仍必须校验） */
  writeCapability?: string;
};

export type NavGroup = {
  /** 稳定 key（默认也是 i18n key） */
  name: string;
  icon: LucideIcon;
  items: NavItem[];
  /** 用户自定义的分组名称 */
  label?: string;
  /** 组级域归属；item 未显式声明时继承 */
  scope: NavScope;
  capability?: string;
};

/** 侧边栏导航分组配置 */
export const navigationGroups: NavGroup[] = [
  {
    // 2026-12-07：「看板」更名「运维看板」；CMDB看板移回「数据看板」组；
    // 作为驾驶舱/看板聚合入口；新增 4 个 CIO 驾驶舱大屏（cmdb-portal 模块 demo）。
    name: "nav.home",
    icon: Home,
    scope: "business",
    items: [
      { name: "nav.dashboard", href: "/dashboard", icon: LayoutDashboard },
      { name: "nav.bigScreen", href: "/big-screen", icon: Monitor },
      { name: "nav.dcRoom3D", href: "/data-room", icon: Monitor },
      { name: "nav.screenResource", href: "/screens/resource", icon: Gauge },
      { name: "nav.screenCostCapacity", href: "/screens/cost-capacity", icon: DollarSign },
      { name: "nav.screenServiceRisk", href: "/screens/service-risk", icon: Activity },
      { name: "nav.screenCompliance", href: "/screens/compliance", icon: ShieldCheck },
    ],
  },
  {
    // 2026-12-07：「数据中心」更名「数据看板」，提升到第二位（「运维看板」之下）；
    // CMDB看板从「运维看板」组移回此处，紧跟「数据中心管理」。
    name: "nav.dataCenter",
    icon: Building2,
    scope: "business",
    items: [
      { name: "nav.workbench", href: "/workbench", icon: LayoutDashboard },
      { name: "nav.ciGovernance", href: "/ci-governance", icon: ShieldCheck, scope: "tenant" },
      { name: "nav.topoCanvas", href: "/topo-canvas", icon: Waypoints },
      { name: "nav.ipamConsole", href: "/ipam", icon: Network },
      { name: "nav.impactAnalysis", href: "/impact-analysis", icon: Zap },
      { name: "nav.ciDetail", href: "/ci-detail", icon: Search },
      { name: "nav.opsObjects", href: "/ops-objects", icon: ListChecks },
    ],
  },
  {
    name: "nav.serverMgmt",
    icon: ServerCog,
    scope: "business",
    items: [
      { name: "nav.servers", href: "/servers", icon: Server },
      // 资产分层（2026-11-24）：OS 层与存储设备从服务器列表分流
      { name: "nav.osManagement", href: "/os-management", icon: Layers },
      { name: "nav.networkDevices", href: "/network-devices", icon: Network },
      { name: "nav.networks", href: "/networks", icon: Router },
      { name: "nav.storageDevices", href: "/storage-devices", icon: HardDrive },
      { name: "nav.snmp", href: "/snmp", icon: Radio },
      { name: "nav.networkDiscovery", href: "/network-discovery", icon: Globe },
      { name: "nav.dbConnections", href: "/db-connections", icon: Database },
      { name: "nav.sshKeys", href: "/ssh-keys", icon: Key },
      { name: "nav.terminal", href: "/terminal", icon: Terminal },
      { name: "nav.remoteDesktop", href: "/remote-desktop", icon: MonitorPlay },
      // 注：/backups 在 backup 模块，放在 nav.systemUsers 组（系统级备份设置）
    ],
  },
  {
    name: "nav.containersVirtualization",
    icon: Box,
    scope: "business",
    items: [
      { name: "nav.containers", href: "/containers", icon: Container },
      {
        name: "nav.containerMonitor",
        href: "/container-monitor",
        icon: Activity,
      },
      { name: "nav.containerLogs", href: "/container-logs", icon: Terminal },
      { name: "nav.images", href: "/images", icon: ImageIcon },
      { name: "nav.volumes", href: "/volumes", icon: HardDrive },
      { name: "nav.virtualMachines", href: "/virtual-machines", icon: Cpu },
      { name: "nav.compose", href: "/compose", icon: Layers },
      {
        name: "nav.snapshotPolicies",
        href: "/snapshot-policies",
        icon: Camera,
      },
      { name: "nav.vmMigrations", href: "/vm-migrations", icon: GitBranch },
      { name: "nav.imageRegistry", href: "/image-registry", icon: Package },
      { name: "nav.kubernetes", href: "/kubernetes", icon: Container },
      { name: "nav.costAnalysis", href: "/cost-analysis", icon: DollarSign },
      { name: "nav.autoScale", href: "/auto-scale", icon: TrendingUp },
    ],
  },
  {
    name: "nav.autoExecution",
    icon: Zap,
    scope: "business",
    items: [
      { name: "nav.scheduledTasks", href: "/scheduled-tasks", icon: Clock },
      { name: "nav.tasks", href: "/tasks", icon: Play },
      { name: "nav.approvals", href: "/approvals", icon: ShieldCheck },
      { name: "nav.agents", href: "/agents", icon: Bot },
      { name: "nav.agentTools", href: "/agents/tools", icon: Wrench },
      { name: "nav.workflows", href: "/workflows", icon: GitBranch },
      {
        name: "nav.workflowProviders",
        href: "/workflows/providers",
        icon: SlidersHorizontal,
      },
      { name: "nav.scripts", href: "/scripts", icon: FileCode },
      {
        name: "nav.configTemplates",
        href: "/config-templates",
        icon: FileText,
      },
    ],
  },
  {
    name: "nav.alertsAI",
    icon: AlertTriangle,
    scope: "business",
    items: [
      { name: "nav.alerts", href: "/alerts", icon: Bell },
      { name: "nav.alertMappings", href: "/alert-mappings", icon: Link2 },
      { name: "nav.alertNoise", href: "/alert-noise", icon: Shield },
      {
        name: "nav.alertCorrelation",
        href: "/alert-correlation-groups",
        icon: Layers,
      },
      {
        name: "nav.rootCauseAnalysis",
        href: "/root-cause-analysis",
        icon: Search,
      },
      { name: "nav.aiRootCause", href: "/ai-root-cause", icon: Brain },
      { name: "nav.topology", href: "/topology", icon: Network },
      { name: "nav.aiInsights", href: "/ai-insights", icon: Lightbulb },
      {
        name: "nav.alertAutoAnalysis",
        href: "/alert-auto-analysis",
        icon: Zap,
      },
      {
        name: "nav.inspectionCenter",
        href: "/inspection-center",
        icon: Activity,
      },
      { name: "nav.alertProviders", href: "/alerts/providers", icon: Radio },
      { name: "nav.zabbixQuery", href: "/zabbix", icon: Activity },
      { name: "nav.prometheusQuery", href: "/prometheus", icon: LineChartIcon },
      { name: "nav.elasticsearchQuery", href: "/elasticsearch", icon: FileSearch },
    ],
  },
  {
    name: "nav.mcp",
    icon: Code2,
    scope: "business",
    items: [
      { name: "nav.mcpOverview", href: "/mcp/overview", icon: LayoutDashboard },
      { name: "nav.mcpTools", href: "/mcp/tools", icon: Wrench },
      {
        name: "nav.mcpExternalServers",
        href: "/mcp/external-servers",
        icon: Server,
      },
      { name: "nav.mcpTester", href: "/mcp/tester", icon: Play },
    ],
  },
  {
    name: "nav.autoRemediation",
    icon: ShieldCheck,
    scope: "business",
    items: [
      {
        name: "nav.remediationPolicies",
        href: "/remediation-policies",
        icon: Wrench,
      },
      {
        name: "nav.remediationDashboard",
        href: "/remediation-dashboard",
        icon: BarChart3,
      },
      {
        name: "nav.remediationExecutions",
        href: "/remediation-executions",
        icon: ListChecks,
      },
      {
        name: "nav.remediationWorkbench",
        href: "/remediation-workbench",
        icon: Workflow,
      },
      { name: "nav.aiRemediations", href: "/ai-remediations", icon: Lightbulb },
    ],
  },
  {
    name: "nav.knowledgeReports",
    icon: BookMarked,
    scope: "business",
    items: [
      { name: "nav.knowledge", href: "/knowledge", icon: BookOpen },
      { name: "nav.auditLogs", href: "/audit", icon: Shield },
      {
        name: "nav.notifications",
        href: "/notifications",
        icon: MessageSquare,
      },
      { name: "nav.reports", href: "/reports", icon: FileText },
    ],
  },
  {
    name: "nav.systemUsers",
    icon: Cog,
    scope: "platform",
    items: [
      { name: "nav.users", href: "/users", icon: Users },
      {
        name: "nav.frontendTests",
        href: "/frontend-tests",
        icon: FlaskConical,
      },
      { name: "nav.toolLinks", href: "/tool-links", icon: Link2 },
      { name: "nav.settings", href: "/settings", icon: Settings },
      // 注：/tools（infra 模块）与 /agents/tools 功能重复（都调用 /agents/tools/* API），
      // 因此不单独暴露，用户通过 /agents/tools 访问工具测试 UI。
    ],
  },
];
