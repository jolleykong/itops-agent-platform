/**
 * CiRelationExplorer — 多维度 CI 关系拓扑（数据中心 · CMDB 看板）
 *
 * 布局演进（2026-11-28 用户反馈驱动）：
 *   v1 关系轴切换器 —— 一次只看一条轴，维度间割裂。
 *   v2 径向辐射   —— 六轴同时在场，但**几百个节点围成一圈、连线交叉，视觉混乱**。
 *   v3 横向树（本版）—— CI 关系本质是"一个中心 → 若干从属"，是树不是圆。
 *                      根在左、逐层向右，兄弟纵向排列，连线用正交折线不斜穿节点。
 *                      节点过多时配合**右侧平级列表**（树不爆炸，信息不丢）。
 *
 * 三个关键设计：
 *   1. tidy tree：后序遍历算子树高度 → 前序分配 y，保证兄弟不重叠、父节点居中。
 *   2. 全画 + 折叠：子项**全部**画出来（旧版截断到 6 个，右侧却说「还有 N 项」，
 *      图上根本没有，用户以为有开关没打开）。数量多时靠「深度」和单节点
 *      −/+ 按钮控制，而不是偷偷截断。
 *   3. 平级列表：点任意节点，右侧按其关系轴分组列出**全部**关系（含被树折叠的），
 *      列表项可点击直接以它为中心重定 —— 树看结构，列表看清单。
 *
 * 维度编码（连线颜色）：宿主紫 / 网络青 / 存储橙 / 数据库蓝 / 位置灰 / 运行层绿
 *   实心点 = CMDB 数字外键精确关联；空心点 = 观测或本地推导
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/**
 * 关系轴。2026-11-29 方案 A 后 **没有 os 轴** ——
 * OS 从「独立节点」改为「设备属性」（RelNode.osFamily / osVersion）。
 * 旧实现的 226 条 os 边里 189 条是同名镜像（同一台机器画两遍）。
 */
export type RelAxis = 'host' | 'storage' | 'network' | 'db' | 'rack' | 'uses';

export interface RelNode {
  key: string;
  class: string;
  name: string;
  ip?: string;
  status?: string;
  /** 虚拟机电源态（后端 RelNode.powerState）：running / stopped / suspended / unknown */
  powerState?: string;
  dup: boolean;
  children: number;
  parents: number;
  axes: RelAxis[];
  dims?: { network?: string; host?: string; storage?: string };
  netObserverCount?: number;
  netLayer?: number;
  netVia?: { host: string; switchName?: string; port?: string };
  /**
   * 操作系统（方案 A：设备属性，不是独立节点）
   *
   * 来自 CMDB 的 Server.osfamily_name / osversion_name，由 cipipe 从
   * Zabbix 的 system.sw.os / system.uname 解析后写入。
   * 只有大类没有版本时（模板兜底）osVersion 为空。
   */
  osFamily?: string;
  osVersion?: string;
  /**
   * 数据库实例的拓扑形态（cipipe 派生，2026-11-29）
   *
   * rac-member / standalone / local-only / unknown。
   * 集群只覆盖 84/114 台实例，剩下的不能靠「没有集群父边」反推身份 ——
   * 那分不清「真单点」和「漏归类」。所以由 cipipe 打显式枚举，这里画徽章。
   */
  dbTopology?: string;
  /** 应用服务静态声明（kkv-3.2.16）：与后端 RelNode 同形，用于虚线 + 未监控标注 */
  appService?: {
    serviceType?: string;
    monitored?: string;
    source?: string;
    dataLayer?: string;
  };
  /** 虚拟化平台（2026-12-11）：vmware / zstack / cloud / unknown，人工覆盖优先 */
  virtualPlatform?: string;
}

export interface RelEdge {
  from: string;
  to: string;
  axis: RelAxis;
  relation: string;
  origin: 'itop' | 'observed' | 'topology' | 'local';
  exact: boolean;
}

const AXIS_COLOR: Record<RelAxis, string> = {
  host: '#534AB7',
  network: '#0F6E56',
  storage: '#993C1D',
  db: '#185FA5',
  rack: '#888780',
  uses: '#993C1D',
};

const AXIS_LABEL: Record<RelAxis, string> = {
  host: '宿主轴',
  network: '网络轴',
  storage: '存储轴',
  db: '数据库',
  rack: '位置',
  uses: '应用依赖',
};

const CLASS_STYLE: Record<string, { fill: string; stroke: string; text: string }> = {
  Server: { fill: '#E6F1FB', stroke: '#185FA5', text: '#042C53' },
  Hypervisor: { fill: '#EEEDFE', stroke: '#534AB7', text: '#26215C' },
  VirtualMachine: { fill: '#E1F5EE', stroke: '#0F6E56', text: '#04342C' },
  DBServer: { fill: '#FAEEDA', stroke: '#854F0B', text: '#412402' },
  // 数据库集群：DBServer 的上层容器，同色系加深一档，一眼看出是「实例的组」
  DBCluster: { fill: '#F5D9A8', stroke: '#6B3E00', text: '#3A2200' },
  NetworkDevice: { fill: '#FBEAF0', stroke: '#993556', text: '#4B1528' },
  // 堆叠/VSS 组：网络的逻辑容器，同色系加深一档（与 DBCluster 同一套语义）
  StackGroup: { fill: '#F6D5E2', stroke: '#7A2342', text: '#3D0F20' },
  StorageSystem: { fill: '#FAECE7', stroke: '#993C1D', text: '#4A1B0C' },
  LogicalVolume: { fill: '#FAECE7', stroke: '#993C1D', text: '#4A1B0C' },
  Rack: { fill: '#F1EFE8', stroke: '#5F5E5A', text: '#2C2C2A' },
  // 机房：位置链的根，用比机柜更深的灰蓝以示层级更高
  Location: { fill: '#E8EDF3', stroke: '#3F5A73', text: '#1C2B38' },
  PDU: { fill: '#FAEEDA', stroke: '#BA7517', text: '#412402' },
  UPS: { fill: '#FAEEDA', stroke: '#BA7517', text: '#412402' },
  // 应用服务：静态声明（非采集），虚线边框与承载节点区分
  AppService: { fill: '#FBEAF0', stroke: '#993556', text: '#4B1528' },
};

/**
 * 数据库实例的拓扑形态徽章（cipipe db_topology）
 *
 * 颜色语义与「缺数据」直接挂钩：unknown 用红色，是因为它意味着宿主没解析出来，
 * 需要人去补，而不是一种正常的部署形态。
 */
const DB_TOPO_STYLE: Record<string, { short: string; color: string; full: string }> = {
  'rac-member': { short: 'RAC', color: '#185FA5', full: 'RAC 集群成员' },
  standalone: { short: '单点', color: '#854F0B', full: '单点实例（独占宿主/单机多库）' },
  'local-only': { short: '本机', color: '#8A8A85', full: '仅本机可达（回环或无地址）' },
  unknown: { short: '待确认', color: '#C0392B', full: '待确认（宿主未解析）' },
};

const CLASS_LABEL: Record<string, string> = {  Server: '物理服务器',
  Hypervisor: '虚拟化宿主',
  VirtualMachine: '虚拟机',
  DBServer: '数据库实例',
  DBCluster: '数据库集群',
  NetworkDevice: '网络设备',
  StackGroup: '交换机堆叠',
  StorageSystem: '存储系统',
  LogicalVolume: '存储卷',
  Rack: '机柜',
  Location: '机房',
  PDU: 'PDU',
  UPS: 'UPS',
  AppService: '应用服务',
};

const NODE_W = 172;
const NODE_H = 32;
const GAP_X = 66;
const GAP_Y = 7;
const PAD = 36;

interface LayoutNode {
  key: string;
  node: RelNode;
  depth: number;
  axis: RelAxis | null;
  parent: LayoutNode | null;
  children: LayoutNode[];
  subtreeH: number;
  x: number;
  y: number;
}

export default function CiRelationExplorer({
  nodes, edges, initialKey, centerKey: controlledCenter, onCenterChange,
}: {
  nodes: RelNode[];
  edges: RelEdge[];
  initialKey?: string;
  /**
   * 受控中心（2026-11-29）。
   *
   * 为什么需要：看板要做「组织 → 机房 → 机柜」层级导航，上方下拉选中机房后
   * 必须把画布中心切换到该机房节点。原组件只有 initialKey（仅初始化时生效），
   * 下拉切换不会反映到画布上。
   * 传了这个 prop 就走受控模式；不传则保持原来的自动选中心行为。
   */
  centerKey?: string | null;
  onCenterChange?: (key: string) => void;
}) {
  const [innerCenterKey, setCenterKey] = useState<string | null>(initialKey ?? null);
  const controlled = controlledCenter !== undefined;
  const centerKey = controlled ? controlledCenter ?? null : innerCenterKey;
  const applyCenter = (key: string) => {
    setCenterKey(key);
    onCenterChange?.(key);
  };
  // 展开深度（2026-11-29 改）
  //
  // 原本硬编码 1..4 按钮，而真实数据最深有 6 层（机房 → 机柜 → 交换机 → 上联交换机
  // → 另一台交换机 → 存储 → 卷），4 层把后半段截掉了，用户看不到完整链路。
  // 现在上限由**数据实际深度**决定，并提供「全部」一次展开到底。
  //
  // 为什么仍保留按钮而不是直接全展开：
  //   实测来广营机房全展开是 630 个节点，画布高约 3 万像素，首屏渲染明显变慢。
  //   让用户按需加深，比每次都全量渲染更好用。
  const [depth, setDepth] = useState<number | 'all'>(2);
  const [activeAxes, setActiveAxes] = useState<Set<RelAxis>>(
    new Set(['host', 'network', 'storage', 'db', 'rack', 'os', 'uses'] as RelAxis[]),
  );
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [fullscreen, setFullscreen] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  /**
   * 只显示物理端口接入 —— 隐藏 VlNNN（SVI/广播域）的 network 边。
   *
   * 为什么需要（2026-11-29 实测）：ARP 采的是交换机 **SVI** 的 ARP 表，
   * 只能证明「这台机器在 VLAN 500 这个广播域里」。实测 1129 个 IP 全部被
   * 2–11 台交换机同时看到，于是 CMDB 里一台服务器被"接"到 7 台交换机上，
   * 邻接表 414 条是 VlNNN、只有 23 条是真物理端口。
   * 这会让图里一个交换机挂几十台设备、层级完全失控。
   * 物理端口（Gi/Te/Ethernet）是 FDB 定位出来的真接入，才是可信的拓扑。
   */
  const [physOnly, setPhysOnly] = useState(false);
  const dragRef = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [canvasSize, setCanvasSize] = useState({ w: 900, h: 620 });

  const nodeByKey = useMemo(() => new Map(nodes.map(n => [n.key, n])), [nodes]);

  /** 邻接表（只保留启用轴） */
  /** VlNNN 是 SVI/广播域观测，不是物理接入 —— physOnly 时剔除 */
  const isVirtualForPort = useCallback((e: RelEdge) => {
    if (!physOnly || e.axis !== 'network') return false;
    return /^[Vv]l\d+/.test(e.relation) || /[Vv]l\d+/.test(e.relation);
  }, [physOnly]);

  /** 无向邻接（右侧平级列表用；树只用有方向的 child） */
  const adj = useMemo(() => {
    const m = new Map<string, { other: string; axis: RelAxis; edge: RelEdge; dir: 'up' | 'down' }[]>();
    for (const e of edges) {
      if (!activeAxes.has(e.axis)) continue;
      if (isVirtualForPort(e)) continue;
      const a = m.get(e.from) ?? [];
      a.push({ other: e.to, axis: e.axis, edge: e, dir: 'up' });
      m.set(e.from, a);
      const b = m.get(e.to) ?? [];
      b.push({ other: e.from, axis: e.axis, edge: e, dir: 'down' });
      m.set(e.to, b);
    }
    return m;
  }, [edges, activeAxes]);

  /**
   * 有方向的父子关系 —— 这是分层正确的关键。
   *
   * 后端的边一律写成 `from=自己 → to=上级`（见 relationRegistry 的 PARENT_RULES）：
   *   network  设备 → 交换机         （交换机是父）
   *   host     VM → Hypervisor → Server（逐级向上）
   *   rack     设备 → 机柜           （机柜是父）
   *   storage  卷 → 存储系统         （存储系统是父）
   *   db       实例 → 承载对象       （承载对象是父）
   * （2026-11-29 起没有 os 轴了：OS 改为设备属性，见下方注释。）
   *
   * 为什么必须区分（2026-11-29 用户反馈「网络设备-网络设备-服务器-机柜」）：
   *   旧版把每条边无向地当子项展开，于是从交换机出发会经由「机柜」这个**父**
   *   再反向展开出机柜里的其它设备，形成
   *       交换机 → 机柜 → 另一台交换机
   *   这种往回绕的路径。机柜是「容器/归属」，一旦作为中转，整张图就乱了。
   *   现在树只朝**子**方向生长：机柜作为父不再展开出兄弟设备。
   */
  const children = useMemo(() => {
    const m = new Map<string, { child: string; axis: RelAxis; edge: RelEdge }[]>();
    for (const e of edges) {
      if (!activeAxes.has(e.axis)) continue;
      if (isVirtualForPort(e)) continue;
      // 所有轴统一：`from=自己 → to=上级`，所以父是 to、子是 from。
      // （2026-11-29 前 os 轴是唯一的反例，它已随方案 A 移除。）
      const [p, c] = [e.to, e.from];
      if (!nodeByKey.has(p) || !nodeByKey.has(c) || p === c) continue;
      const arr = m.get(p) ?? [];
      if (!arr.some(x => x.child === c)) arr.push({ child: c, axis: e.axis, edge: e });
      m.set(p, arr);
    }
    return m;
  }, [edges, activeAxes, nodeByKey, isVirtualForPort]);

  /** 上溯链：从该节点一路向上（父），用于顶部提示「它在哪一层」 */
  const ancestorsOf = useCallback((key: string) => {
    const out: { key: string; axis: RelAxis; relation: string }[] = [];
    const seen = new Set<string>([key]);
    let cur = key;
    for (let i = 0; i < 8; i++) {
      const link = (adj.get(cur) ?? []).find(l => l.dir === 'up');
      if (!link) break;
      // 只沿「父」方向：所有轴的 to 都是父
      const parentKey = link.edge.to;
      if (parentKey === cur || seen.has(parentKey)) break;
      if (!nodeByKey.has(parentKey)) break;
      seen.add(parentKey);
      out.push({ key: parentKey, axis: link.axis, relation: link.edge.relation });
      cur = parentKey;
    }
    return out;
  }, [adj, nodeByKey]);

  /** 无中心时选连接最多的 CI */
  const defaultCenter = useMemo(() => {
    // 选默认中心的三条约束（都来自实测踩坑）：
    //   ① 不选度最高的 —— 那通常是交换机（接上百台设备），一开图 200+ 节点
    //   ② 必须**有子节点** —— 否则开图只有一个孤零零的方块（第一次改完就这样）
    //   ③ 子节点数在 2..10 之间 —— 有内容但不爆炸
    const kidCount = (k: string) => (children.get(k) ?? []).length;
    let pick: { key: string; n: number } | null = null;
    let weak: { key: string; n: number } | null = null;
    let fallback: { key: string; n: number } | null = null;
    for (const n of nodes) {
      const deg = (adj.get(n.key) ?? []).length;
      const kids = kidCount(n.key);
      if (!fallback || deg > fallback.n) fallback = { key: n.key, n: deg };
      if (kids >= 1 && (!weak || kids > weak.n)) weak = { key: n.key, n: kids };
      if (kids >= 2 && kids <= 10 && (!pick || kids > pick.n)) pick = { key: n.key, n: kids };
    }
    return (pick ?? weak ?? fallback)?.key;
  }, [nodes, adj, children]);

  /**
   * 自动中心**只定一次**。
   *
   * 踩坑（2026-11-29）：defaultCenter 依赖 children，而 children 随「只看物理端口」
   * 过滤重算 —— 结果一勾选，中心节点就从机柜跳到某台交换机，整张图瞬间换掉。
   * 过滤只该改「看到多少」，不该改「从哪看」。
   */
  const [autoCenter, setAutoCenter] = useState<string | null>(null);
  useEffect(() => {
    // 受控模式下、且已有明确中心时，不许自动选中心
    // （否则上方下拉选的机房会被覆盖回自动结果）。
    // centerKey 为空表示"还没选"，此时仍应自动定一次，否则开图无中心。
    if (controlled && centerKey) return;
    if (!autoCenter && !centerKey && defaultCenter) setAutoCenter(defaultCenter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaultCenter]);
  const center = centerKey && nodeByKey.has(centerKey)
    ? centerKey
    : (autoCenter && nodeByKey.has(autoCenter) ? autoCenter : defaultCenter);

  /**
   * 从当前中心出发的**真实最大深度**（2026-11-29）。
   *
   * 用途：深度按钮上限不再硬编码 4。实测来广营机房最深 6 层
   * （机房 → 机柜 → 交换机 → 上联 → 交换机 → 存储 → 卷），
   * 木樨园只有 3 层，单机柜 3 层 —— 不同中心的实际深度差别很大，
   * 按钮数量应该跟着数据走。
   *
   * 复杂度 O(可达节点数)，有 visited 去重，不会因环死循环。
   */
  const maxTreeDepth = useMemo(() => {
    if (!center) return 1;
    const visited = new Set<string>([center]);
    let best = 0;
    const walk = (key: string, d: number) => {
      if (d > best) best = d;
      if (d > 40) return;   // 防御：数据异常时不无限递归
      for (const l of children.get(key) ?? []) {
        if (visited.has(l.child)) continue;
        visited.add(l.child);
        walk(l.child, d + 1);
        visited.delete(l.child);
      }
    };
    walk(center, 0);
    return Math.max(1, best);
  }, [center, children]);

  // 深度收敛：中心换了、数据比原深度浅时，把 depth 拉回到真实上限，
  // 否则按钮区没有一个高亮项（例如原设 6 层，切到只有 3 层的机房）。
  useEffect(() => {
    if (typeof depth === 'number' && depth > maxTreeDepth) setDepth(maxTreeDepth);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [maxTreeDepth]);

  /**
   * 'all' → 不限制（Infinity）。但**仍受数据真实深度约束** ——
   * children 里没有更深的关系就自然停下，不会凭空多画。
   */
  const depthLimit = depth === 'all' ? Infinity : depth;

  /** 建树 + tidy 布局 */
  const layout = useMemo(() => {
    if (!center) return { root: null as LayoutNode | null, all: [] as LayoutNode[] };
    const visited = new Set<string>([center]);

    const build = (key: string, d: number, axis: RelAxis | null, parent: LayoutNode | null): LayoutNode => {
      const n = nodeByKey.get(key);
      const ln: LayoutNode = {
        key, node: n as RelNode, depth: d, axis, parent,
        children: [], subtreeH: NODE_H, x: 0, y: 0,
      };
      if (!n || d >= depthLimit || collapsed.has(key)) return ln;

      // 只沿「子」方向生长（机柜/交换机这类父节点不会被当成中转站）。
      // 不截断：能画多少画多少 —— 之前限制 6 个，导致右侧说「还有 N 项」但图上
      // 根本没有，用户以为有开关没打开（2026-11-29 反馈）。
      // 节点多时靠「深度」和单节点折叠按钮控制，而不是偷偷截断。
      const links = (children.get(key) ?? [])
        .filter(l => !visited.has(l.child))
        .sort((x, y) => x.axis.localeCompare(y.axis) || x.child.localeCompare(y.child));

      for (const l of links) {
        if (visited.has(l.child)) continue;
        visited.add(l.child);
        ln.children.push(build(l.child, d + 1, l.axis, ln));
      }
      return ln;
    };

    const root = build(center, 0, null, null);

    const measure = (t: LayoutNode): number => {
      if (t.children.length === 0) {
        t.subtreeH = NODE_H;
        return t.subtreeH;
      }
      let h = 0;
      for (const c of t.children) h += measure(c) + GAP_Y;
      t.subtreeH = Math.max(NODE_H, h - GAP_Y);
      return t.subtreeH;
    };
    const place = (t: LayoutNode, x: number, yTop: number) => {
      t.x = x;
      t.y = yTop + t.subtreeH / 2;
      let cy = yTop;
      for (const c of t.children) {
        place(c, x + NODE_W + GAP_X, cy);
        cy += c.subtreeH + GAP_Y;
      }
    };
    measure(root);
    place(root, 0, 0);

    const all: LayoutNode[] = [];
    const walk = (t: LayoutNode) => { all.push(t); t.children.forEach(walk); };
    walk(root);
    return { root, all };
  }, [center, depthLimit, children, nodeByKey, collapsed]);

  /** 世界尺寸（布局坐标系） */
  const world = useMemo(() => {
    if (layout.all.length === 0) return { w: 800, h: 400 };
    let maxX = 0, maxY = 0, minY = Infinity;
    for (const t of layout.all) {
      maxX = Math.max(maxX, t.x + NODE_W);
      maxY = Math.max(maxY, t.y + NODE_H / 2);
      minY = Math.min(minY, t.y - NODE_H / 2);
    }
    return { w: maxX, h: maxY - minY, minY };
  }, [layout]);

  /** 画布尺寸跟踪（折叠/全屏后要重算） */
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const ro = new ResizeObserver(entries => {
      for (const e of entries) {
        const r = e.contentRect;
        if (r.width > 0 && r.height > 0) {
          setCanvasSize({ w: Math.round(r.width), h: Math.round(r.height) });
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [fullscreen]);

  /** 自动适配：让整棵树刚好落进画布
   *
   *  横向树的通病是「层数少、兄弟多」→ 又瘦又高，不缩放只能看到一角。
   *  这里在中心/深度/折叠变化后重算一次 zoom，并纵向居中。
   *  注意上限 1：树小时不放大，避免节点字发虚。
   */
  useEffect(() => {
    if (!layout.root) return;
    const padX = PAD * 2;
    const padY = PAD * 2;
    const zx = (canvasSize.w - padX) / Math.max(world.w, 1);
    const zy = (canvasSize.h - padY) / Math.max(world.h, 1);
    // 下限 0.5：再小字号就不可读了，宁可溢出靠拖拽看
    const z = Math.max(0.5, Math.min(1, Math.min(zx, zy)));
    setZoom(z);
    // 纵向居中：把世界中心对到画布中心
    const cy = canvasSize.h / 2 - (world.h / 2) * z - PAD;
    setPan({ x: 0, y: cy });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [center, depthLimit, collapsed, canvasSize, world.w, world.h]);

  /**
   * 滚轮 = 滚动视图；Ctrl/⌘ + 滚轮 = 缩放（2026-11-29 用户要求）。
   *
   * 原来滚轮直接缩放，长图（实测全展开 630 节点、画布高约 3 万像素）根本没法
   * 滚着看，只能拖拽。改成通用约定：滚轮滚动，修饰键才缩放。
   *
   * ⚠️ 两个坑：
   *   ① React 的 onWheel 走 passive 监听，里面调 preventDefault 无效
   *      （Chrome 报 "Unable to preventDefault inside passive event listener"），
   *      页面会跟着一起滚。
   *   ② 监听不能只绑在 canvasRef 上：本组件在全屏切换/条件渲染时
   *      ref 会变，用一个 `[]` 依赖的 effect 会绑到已失效的节点上，
   *      表现为「滚轮完全没反应」（首次实装就踩了）。
   *   故挂到 window，用 contains 判断事件是否落在画布内。
   */
  useEffect(() => {
    const handler = (ev: WheelEvent) => {
      const el = canvasRef.current;
      if (!el || !el.contains(ev.target as Node)) return;

      // Ctrl 或 ⌘ 才缩放（macOS 触控板双指捏合会带上 ctrlKey）
      if (ev.ctrlKey || ev.metaKey) {
        ev.preventDefault();
        setZoom(z => Math.min(2.5, Math.max(0.15, z * (ev.deltaY > 0 ? 0.9 : 1.1))));
        return;
      }

      // 普通滚轮滚动：Shift 或主要 delta 在横向时水平滚
      ev.preventDefault();
      const horizontal = ev.shiftKey || Math.abs(ev.deltaX) > Math.abs(ev.deltaY);
      setPan(p => horizontal
        ? { x: p.x - (ev.shiftKey ? ev.deltaY : ev.deltaX), y: p.y }
        : { x: p.x, y: p.y - ev.deltaY });
    };

    window.addEventListener('wheel', handler, { passive: false });
    return () => window.removeEventListener('wheel', handler);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && fullscreen) setFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullscreen]);

  /**
   * 导出当前视图（PNG / PDF）——2026-11-29 用户要求。
   *
   * ## 为什么克隆 SVG 而不是截屏
   * 画布是 SVG，克隆后可以**去掉当前的 pan/zoom transform**，按世界尺寸
   * 完整导出（用户缩放到 30% 看局部，导出的仍应是全图）。截屏只能拿到
   * 视口里那点内容。
   *
   * ## PNG 走 canvas
   * SVG → Blob → Image → canvas → toBlob。scale=2 保证文字清晰。
   *
   * ## PDF 走浏览器打印（矢量）
   * 把 SVG 塞进新窗口再调 print()，用户选「另存为 PDF」。
   * 比 jsPDF 好：不引依赖、文字是矢量的、放大不糊。
   * @page 尺寸按图实际大小设，避免被 A4 截断。
   */
  const exportSvg = useCallback(() => {
    const el = svgRef.current;
    if (!el || !layout.root) return null;

    const clone = el.cloneNode(true) as SVGSVGElement;
    const w = Math.max(240, Math.ceil(world.w + PAD * 2));
    const h = Math.max(160, Math.ceil(world.h + PAD * 2));

    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
    clone.setAttribute('width', String(w));
    clone.setAttribute('height', String(h));
    clone.setAttribute('viewBox', `0 0 ${w} ${h}`);

    // 去掉当前视口的 pan/zoom，只保留 PAD 边距
    const g = clone.querySelector('g');
    g?.setAttribute('transform', `translate(${PAD},${PAD})`);

    // 白底 + 标题水印（导出的图放进报告需要说明来源）
    const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    bg.setAttribute('x', '0');
    bg.setAttribute('y', '0');
    bg.setAttribute('width', String(w));
    bg.setAttribute('height', String(h));
    bg.setAttribute('fill', '#ffffff');
    clone.insertBefore(bg, clone.firstChild);

    const title = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    title.setAttribute('x', String(PAD));
    title.setAttribute('y', '18');
    title.setAttribute('font-size', '13');
    title.setAttribute('font-family', 'system-ui, -apple-system, sans-serif');
    title.setAttribute('fill', '#6b7280');
    title.textContent =
      `CMDB 关系拓扑 · 中心：${layout.root.node.name} · ${layout.all.length} 节点 · `
      + `${new Date().toLocaleString('zh-CN')}`;
    clone.appendChild(title);

    return {
      svg: new XMLSerializer().serializeToString(clone),
      w, h,
      baseName: `cmdb-topology-${layout.root.node.name}-${new Date().toISOString().slice(0, 10)}`,
    };
  }, [layout, world]);

  const downloadPng = useCallback(() => {
    const out = exportSvg();
    if (!out) return;
    const blob = new Blob([out.svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const scale = 2;   // 2 倍分辨率，文字不糊
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(out.w * scale);
      canvas.height = Math.round(out.h * scale);
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(b => {
        if (!b) return;
        const a = document.createElement('a');
        a.href = URL.createObjectURL(b);
        a.download = `${out.baseName}.png`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      }, 'image/png');
      URL.revokeObjectURL(url);
    };
    img.onerror = () => URL.revokeObjectURL(url);
    img.src = url;
  }, [exportSvg]);

  const downloadPdf = useCallback(() => {
    const out = exportSvg();
    if (!out) return;
    const win = window.open('', '_blank');
    if (!win) {
      // 弹窗被拦：退回 PNG，至少能拿到图
      downloadPng();
      return;
    }
    win.document.write(
      `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${out.baseName}</title>
       <style>
         @page { size: ${out.w}px ${out.h}px; margin: 0; }
         html,body { margin:0; padding:0; background:#fff; }
         svg { display:block; }
       </style></head><body>${out.svg}</body></html>`);
    win.document.close();
    // 等 SVG 渲染完再调打印（否则可能打印空白页）
    win.onload = () => { win.focus(); win.print(); };
    setTimeout(() => { try { win.focus(); win.print(); } catch { /* 已打印 */ } }, 400);
  }, [exportSvg, downloadPng]);


  const reset = () => { setZoom(1); setPan({ x: 0, y: 0 }); };
  const centerOn = (key: string) => {
    applyCenter(key); setSelected(key); reset(); setCollapsed(new Set());
  };
  const toggleCollapse = (key: string) => {
    setCollapsed(prev => {
      const s = new Set(prev);
      if (s.has(key)) s.delete(key); else s.add(key);
      return s;
    });
  };

  const searchHits = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return nodes
      .filter(n => n.name.toLowerCase().includes(q) || (n.ip ?? '').includes(q))
      .slice(0, 8);
  }, [nodes, query]);

  /** 右侧平级列表：焦点节点的全部关系（含被树折叠的），按轴分组 */
  const focusKey = selected ?? center;
  const focusNode = focusKey ? nodeByKey.get(focusKey) : undefined;
  const focusGroups = useMemo(() => {
    const g = new Map<RelAxis, { key: string; name: string; cls: string; relation: string; exact: boolean }[]>();
    if (!focusKey) return g;
    for (const l of adj.get(focusKey) ?? []) {
      const nb = nodeByKey.get(l.other);
      if (!nb) continue;
      const arr = g.get(l.axis) ?? [];
      if (!arr.some(x => x.key === l.other)) {
        arr.push({
          key: l.other, name: nb.name, cls: nb.class,
          relation: (l.dir === 'up' ? '↑ ' : '↓ ') + l.edge.relation,
          exact: l.edge.exact,
        });
      }
      g.set(l.axis, arr);
    }
    return g;
  }, [focusKey, adj, nodeByKey]);

  const selNode = selected ? nodeByKey.get(selected) : undefined;
  const totalFocus = [...focusGroups.values()].reduce((s, a) => s + a.length, 0);

  const shellStyle: React.CSSProperties = fullscreen
    ? { position: 'fixed', inset: 0, zIndex: 9999, background: '#fff', padding: 12, display: 'flex', flexDirection: 'column' }
    : {};

  return (
    <div style={shellStyle}>
      {/*
        层级面包屑（2026-11-29 用户要求）。
        痛点：双击某节点把它变成中心后，它的父级及以上**完全消失**，
        退不回去——只能靠搜索或重新选机房。
        面包屑常驻在顶部，从根到当前中心一路可点，点任意一级即回跳。
        与右侧面板的「上级链」不重复：那个只在选中节点时显示，这个是导航。
      */}
      {(() => {
        const cur = center ? nodeByKey.get(center) : undefined;
        if (!cur) return null;
        const anc = ancestorsOf(cur.key).reverse();   // 根 → 当前
        const path = [...anc.map(a => ({ key: a.key, axis: a.axis })), { key: cur.key, axis: null as RelAxis | null }];
        if (path.length <= 1) {
          return (
            <div data-testid="cmdb-breadcrumb" style={{ fontSize: 11.5, color: '#9ca3af', marginBottom: 6 }}>
              层级根：{cur.name}（无上级关系）
            </div>
          );
        }
        return (
          <div data-testid="cmdb-breadcrumb" style={{
            display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2,
            marginBottom: 6, padding: '5px 9px', background: '#f8fafc',
            border: '1px solid #e8ecf1', borderRadius: 8, fontSize: 12,
          }}>
            <span style={{ color: '#9ca3af', marginRight: 4 }}>层级</span>
            {path.map((p, i) => {
              const n = nodeByKey.get(p.key);
              const isLast = i === path.length - 1;
              return (
                <span key={p.key} style={{ display: 'inline-flex', alignItems: 'center' }}>
                  <span
                    onClick={() => { if (!isLast) centerOn(p.key); }}
                    title={isLast ? '当前中心' : `回到：${n?.name ?? p.key}`}
                    style={{
                      cursor: isLast ? 'default' : 'pointer',
                      color: isLast ? '#111827' : (p.axis ? AXIS_COLOR[p.axis] : '#374151'),
                      fontWeight: isLast ? 600 : 400,
                      textDecoration: isLast ? 'none' : 'underline dotted',
                      maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {n?.name ?? p.key}
                  </span>
                  {!isLast && <span style={{ color: '#c7cbd1', margin: '0 3px' }}>›</span>}
                </span>
              );
            })}
            <button
              className="btn"
              style={{ fontSize: 11, padding: '2px 7px', marginLeft: 8 }}
              onClick={() => {
                // 「上一级」是最常用的回退动作，单独给个按钮，不用在面包屑里找
                const up = anc[anc.length - 1];
                if (up) centerOn(up.key);
              }}
              disabled={anc.length === 0}
              title="回到上一级"
            >
              ↑ 上一级
            </button>
          </div>
        );
      })()}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 8 }}>
        <div style={{ position: 'relative' }}>
          <input
            className="search"
            placeholder="搜索 CI 名称 / IP，回车定位"
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && searchHits[0]) { centerOn(searchHits[0].key); setQuery(''); } }}
            style={{ width: 220 }}
          />
          {searchHits.length > 0 && (
            <div style={{
              position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 20,
              background: '#fff', border: '1px solid #e5e7eb', borderRadius: 8,
              boxShadow: '0 6px 20px rgba(16,24,40,.12)', marginTop: 4, overflow: 'hidden',
            }}>
              {searchHits.map(h => (
                <div
                  key={h.key}
                  onClick={() => { centerOn(h.key); setQuery(''); }}
                  style={{ padding: '6px 10px', fontSize: 12, cursor: 'pointer', borderBottom: '1px solid #f3f4f6' }}
                >
                  <span style={{ color: '#6b7280', marginRight: 6 }}>{CLASS_LABEL[h.class] ?? h.class}</span>
                  {h.name}
                </div>
              ))}
            </div>
          )}
        </div>

        <span style={{ fontSize: 12, color: '#6b7280' }}>深度</span>
        {/* 上限跟真实数据走：maxTreeDepth 由当前中心可达的最深层决定，
            不再硬编码 1..4。界面最多列 6 个数字按钮（再多就挤不下），
            超过 6 层时用「全部」一次到底。 */}
        {Array.from({ length: Math.min(maxTreeDepth, 6) }, (_, i) => i + 1).map(d => (
          <button
            key={d}
            className={`btn${depth === d ? ' primary' : ''}`}
            style={{ fontSize: 11.5, padding: '4px 9px' }}
            onClick={() => setDepth(d)}
            title={d === maxTreeDepth ? `最深 ${maxTreeDepth} 层（数据到此为止）` : `${d} 层`}
          >
            {d}
          </button>
        ))}
        <button
          className={`btn${depth === 'all' ? ' primary' : ''}`}
          style={{ fontSize: 11.5, padding: '4px 9px' }}
          onClick={() => setDepth('all')}
          title={`全部展开（本中心实际最深 ${maxTreeDepth} 层）`}
        >
          全部
        </button>

        <span style={{ fontSize: 12, color: '#6b7280', marginLeft: 6 }}>维度</span>
        {(Object.keys(AXIS_LABEL) as RelAxis[]).map(a => {
          const on = activeAxes.has(a);
          return (
            <button
              key={a}
              onClick={() => setActiveAxes(prev => {
                const s = new Set(prev);
                if (s.has(a)) s.delete(a); else s.add(a);
                return s;
              })}
              style={{
                fontSize: 11.5, padding: '4px 9px', borderRadius: 6, cursor: 'pointer',
                border: `1px solid ${on ? AXIS_COLOR[a] : '#e5e7eb'}`,
                background: on ? `${AXIS_COLOR[a]}14` : '#fff',
                color: on ? AXIS_COLOR[a] : '#9ca3af',
              }}
            >
              {AXIS_LABEL[a]}
            </button>
          );
        })}

        <label
          title="VlNNN 是交换机 SVI 上的 ARP 观测（同广播域），不是物理接入。勾上只看 FDB 定位出的真实物理端口。"
          style={{
            display: 'flex', alignItems: 'center', gap: 4, fontSize: 11.5, cursor: 'pointer',
            color: physOnly ? '#0F6E56' : '#9ca3af', marginLeft: 4,
            border: `1px solid ${physOnly ? '#0F6E56' : '#e5e7eb'}`,
            borderRadius: 6, padding: '3px 8px',
            background: physOnly ? '#0F6E5614' : '#fff',
          }}
        >
          <input
            type="checkbox"
            checked={physOnly}
            onChange={e => setPhysOnly(e.target.checked)}
            style={{ margin: 0, width: 12, height: 12 }}
          />
          只看物理端口
        </label>

        <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
          <button className="btn" style={{ fontSize: 11.5 }} onClick={() => setZoom(z => Math.min(2.5, z * 1.2))}>放大</button>
          <button className="btn" style={{ fontSize: 11.5 }} onClick={() => setZoom(z => Math.max(0.15, z * 0.83))}>缩小</button>
          <button className="btn" style={{ fontSize: 11.5 }} onClick={reset}>复位</button>
          <button
            className="btn"
            style={{ fontSize: 11.5 }}
            onClick={() => {
              const zx = (canvasSize.w - PAD * 2) / Math.max(world.w, 1);
              const zy = (canvasSize.h - PAD * 2) / Math.max(world.h, 1);
              const z = Math.max(0.5, Math.min(1, Math.min(zx, zy)));
              setZoom(z);
              setPan({ x: 0, y: canvasSize.h / 2 - (world.h / 2) * z - PAD });
            }}
          >
            适应画布
          </button>
          <button className="btn" style={{ fontSize: 11.5 }} onClick={() => setCollapsed(new Set())}>全部展开</button>
          <button className="btn" style={{ fontSize: 11.5 }} onClick={downloadPng} title="导出当前全图为 PNG（2 倍分辨率）">
            导出图片
          </button>
          <button className="btn" style={{ fontSize: 11.5 }} onClick={downloadPdf} title="在新窗口打开矢量图并调起打印，可另存为 PDF">
            导出 PDF
          </button>
          <button className="btn" style={{ fontSize: 11.5 }} onClick={() => setFullscreen(f => !f)}>
            {fullscreen ? '退出全屏' : '全屏'}
          </button>
        </span>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 276px', gap: 10, flex: fullscreen ? 1 : undefined, minHeight: 0 }}>
        {/* 画布：横向树 */}
        <div
          ref={canvasRef}
          style={{
            position: 'relative', height: fullscreen ? '100%' : 620, minHeight: 0,
            background: '#fcfcfd',
            border: '1px solid #e5e7eb', borderRadius: 10, overflow: 'hidden',
            userSelect: 'none', WebkitUserSelect: 'none', cursor: dragRef.current ? 'grabbing' : 'grab',
          }}
          onMouseDown={e => {
            if ((e.target as Element).closest('g[data-node]')) return;
            dragRef.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
          }}
          onMouseMove={e => {
            const d = dragRef.current;
            if (!d) return;
            setPan({ x: d.px + (e.clientX - d.x), y: d.py + (e.clientY - d.y) });
          }}
          onMouseUp={() => { dragRef.current = null; }}
          onMouseLeave={() => { dragRef.current = null; }}
        >
          {!layout.root ? (
            <div style={{ padding: 24, fontSize: 12, color: '#6b7280' }}>暂无 CI 关系数据</div>
          ) : (
            <svg
              ref={svgRef}
              width="100%" height="100%"
              role="img"
              aria-label={`以 ${layout.root.node.name} 为中心的树状 CI 关系图，共 ${layout.all.length} 个节点`}
            >
              <g transform={`translate(${pan.x + PAD},${pan.y + PAD}) scale(${zoom})`}>
                {/* 连线：正交折线，不斜穿节点 */}
                {layout.all.map(t => {
                  if (!t.parent) return null;
                  const px = t.parent.x + NODE_W;
                  const py = t.parent.y;
                  const midX = px + GAP_X / 2;
                  const dim = !!selected && !(t.key === selected || t.parent.key === selected);
                  return (
                    <path
                      key={`e-${t.key}`}
                      d={`M${px},${py} H${midX} V${t.y} H${t.x}`}
                      fill="none"
                      stroke={AXIS_COLOR[t.axis ?? 'host']}
                      strokeWidth={1.2}
                      opacity={dim ? 0.15 : 0.55}
                      // 依赖边用虚线：与承载实线视觉分开，避免把「服务连库」
                      // 误读成「库挂在服务下」（多对多 vs 唯一父）
                      strokeDasharray={t.axis === 'uses' ? '5 4' : undefined}
                    />
                  );
                })}

                {layout.all.map(t => {
                  const st = CLASS_STYLE[t.node.class] ?? { fill: '#F1EFE8', stroke: '#888780', text: '#2C2C2A' };
                  const isRoot = t.depth === 0;
                  const isSel = selected === t.key;
                  const isCollapsed = collapsed.has(t.key);
                  const short = t.node.name.length > 21 ? `${t.node.name.slice(0, 20)}…` : t.node.name;
                  const clsLabel = CLASS_LABEL[t.node.class] ?? t.node.class;
                  const hasKids = t.children.length > 0;
                  return (
                    <g key={t.key} data-node="1" style={{ cursor: 'pointer' }}>
                      <title>
                        {`${clsLabel} · ${t.node.name}`
                          + (t.node.ip ? ` · ${t.node.ip}` : '')
                          + (t.node.osFamily
                              ? `\n操作系统：${t.node.osFamily}${t.node.osVersion ? ' ' + t.node.osVersion : ''}`
                              : '')
                          + (t.node.dbTopology && DB_TOPO_STYLE[t.node.dbTopology]
                              ? `\n拓扑形态：${DB_TOPO_STYLE[t.node.dbTopology].full}`
                              : '')
                          + (t.node.appService
                              ? `\n应用服务：${t.node.appService.serviceType ?? ''}`
                                + ` · 监控=${t.node.appService.monitored ?? 'unknown'}`
                                + ` · 来源=${t.node.appService.source ?? 'static'}`
                                + (t.node.appService.monitored === 'no'
                                    ? '（未纳管，静态声明）' : '')
                              : '')
                          + '\n双击：以此为中心 ｜ 单击：看平级列表'}
                      </title>
                      <rect
                        x={t.x} y={t.y - NODE_H / 2}
                        width={NODE_W} height={NODE_H} rx={6}
                        fill={st.fill}
                        stroke={isRoot ? '#534AB7' : isSel ? st.stroke : '#e2e5e9'}
                        strokeWidth={isRoot ? 2 : isSel ? 1.8 : 0.8}
                        onClick={ev => { ev.stopPropagation(); setSelected(isSel ? null : t.key); }}
                        onDoubleClick={ev => { ev.stopPropagation(); centerOn(t.key); }}
                      />
                      <rect
                        x={t.x} y={t.y - NODE_H / 2} width={4} height={NODE_H} rx={2}
                        fill={st.stroke} style={{ pointerEvents: 'none' }}
                      />
                      <text x={t.x + 12} y={t.y - 6} fontSize={10.5} fill={st.text} style={{ pointerEvents: 'none' }}>
                        {clsLabel}
                      </text>
                      {/* OS 徽章（方案 A：OS 是设备属性，不再占一个节点）。
                          右对齐到框内，用强调色区分「这是属性不是类型」。
                          只有 Server 有 —— 交换机/存储/DB 实例本就不该有 OS。 */}
                      {t.node.osFamily && (
                        <text
                          x={t.x + NODE_W - 8} y={t.y - 6}
                          textAnchor="end" fontSize={9.5}
                          fill="#185FA5"
                          style={{ pointerEvents: 'none', fontWeight: 500 }}
                        >
                          {t.node.osFamily}
                          {t.node.osVersion ? ` ${t.node.osVersion}` : ''}
                        </text>
                      )}
                      {/* 拓扑形态徽章：单点库也要能自证身份。
                          与 OS 徽章同位置（DBServer 没有 OS，不会撞）。 */}
                      {!t.node.osFamily && t.node.dbTopology && DB_TOPO_STYLE[t.node.dbTopology] && (
                        <text
                          x={t.x + NODE_W - 8} y={t.y - 6}
                          textAnchor="end" fontSize={9.5}
                          fill={DB_TOPO_STYLE[t.node.dbTopology].color}
                          style={{ pointerEvents: 'none', fontWeight: 500 }}
                        >
                          {DB_TOPO_STYLE[t.node.dbTopology].short}
                        </text>
                      )}
                      {/* 应用服务徽章：未监控的显式标出，别让人误以为已纳管。
                          与 OS/拓扑徽章同位置（AppService 没有 OS/dbTopology）。 */}
                      {t.node.appService && (
                        <text
                          x={t.x + NODE_W - 8} y={t.y - 6}
                          textAnchor="end" fontSize={9.5}
                          fill={t.node.appService.monitored === 'no' ? '#C0392B' : '#993556'}
                          style={{ pointerEvents: 'none', fontWeight: 500 }}
                        >
                          {t.node.appService.monitored === 'no' ? '未监控' :
                            (t.node.appService.monitored ?? '服务')}
                        </text>
                      )}
                      <text
                        x={t.x + 12} y={t.y + 9}
                        fontSize={11.5} fill={st.text} fontWeight={isRoot ? 500 : 400}
                        style={{ pointerEvents: 'none' }}
                      >
                        {short}
                      </text>
                      {(hasKids || isCollapsed) && t.depth > 0 && t.depth < depthLimit && (
                        <g onClick={ev => { ev.stopPropagation(); toggleCollapse(t.key); }} style={{ cursor: 'pointer' }}>
                          <circle cx={t.x + NODE_W + 11} cy={t.y} r={8} fill="#fff" stroke="#c7cbd1" strokeWidth={0.8} />
                          <text
                            x={t.x + NODE_W + 11} y={t.y}
                            textAnchor="middle" dominantBaseline="central"
                            fontSize={11} fill="#5F5E5A" style={{ pointerEvents: 'none' }}
                          >
                            {isCollapsed ? '+' : '−'}
                          </text>
                        </g>
                      )}
                    </g>
                  );
                })}
              </g>
            </svg>
          )}

          <div style={{
            position: 'absolute', left: 10, bottom: 10, background: 'rgba(255,255,255,.92)',
            border: '1px solid #e5e7eb', borderRadius: 8, padding: '6px 9px', fontSize: 10.5, color: '#6b7280',
          }}>
            <div style={{ marginBottom: 3 }}>
              {layout.all.length} 节点
              {collapsed.size > 0 && <span style={{ color: '#b45309' }}> · 已折叠 {collapsed.size}</span>}
              {/* 全展开时节点数会到几百个，画布很长。明确报出来，
                  免得用户以为卡住了 —— 实测来广营机房「全部」是 630 节点。 */}
              {depth === 'all' && layout.all.length > 400 && (
                <span style={{ color: '#b45309' }}> · 节点较多，可降深度或折叠分支</span>
              )}
            </div>
            <div>双击节点 = 以此为中心 ｜ 点 −/+ 折叠 ｜ 拖拽平移 ｜ 滚轮缩放</div>
          </div>
        </div>

        {/* 右侧：平级列表 */}
        <div style={{ overflow: 'auto', maxHeight: fullscreen ? '100%' : 620 }}>
          {focusNode ? (
            <div className="mini-card">
              <h4 style={{ marginBottom: 5, wordBreak: 'break-all', fontSize: 12.5 }}>{focusNode.name}</h4>
              <div style={{ fontSize: 11, color: '#6b7280', marginBottom: 2 }}>
                {CLASS_LABEL[focusNode.class] ?? focusNode.class}
                {focusNode.ip ? ` · ${focusNode.ip}` : ''}
              </div>
              {focusNode.osFamily && (
                <div style={{ fontSize: 11, marginBottom: 2 }}>
                  <span style={{ color: '#9ca3af' }}>操作系统：</span>
                  <span style={{ color: '#185FA5', fontWeight: 500 }}>
                    {focusNode.osFamily}
                    {focusNode.osVersion ? ` ${focusNode.osVersion}` : ''}
                  </span>
                </div>
              )}
              {focusNode.dbTopology && DB_TOPO_STYLE[focusNode.dbTopology] && (
                <div style={{ fontSize: 11, marginBottom: 2 }}>
                  <span style={{ color: '#9ca3af' }}>拓扑形态：</span>
                  <span style={{ color: DB_TOPO_STYLE[focusNode.dbTopology].color, fontWeight: 500 }}>
                    {DB_TOPO_STYLE[focusNode.dbTopology].full}
                  </span>
                </div>
              )}
              <div style={{ fontSize: 11, color: '#9ca3af' }}>
                共 {totalFocus} 条平级关系{focusKey === center ? '（当前中心）' : ''}
              </div>
              {/* 上溯链：把「它在哪一层」直接写出来，避免看图猜层级 */}
              {(() => {
                const anc = ancestorsOf(focusNode.key);
                if (anc.length === 0) return (
                  <div style={{ fontSize: 11, color: '#0F6E56', marginTop: 6 }}>
                    层级根：无上级关系
                  </div>
                );
                return (
                  <div style={{ fontSize: 11, color: '#6b7280', marginTop: 6, lineHeight: 1.7 }}>
                    <span style={{ color: '#9ca3af' }}>上级链：</span>
                    {anc.map(a => (
                      <span key={a.key}>
                        <span
                          onClick={() => centerOn(a.key)}
                          style={{ color: AXIS_COLOR[a.axis], cursor: 'pointer', textDecoration: 'underline dotted' }}
                        >
                          {nodeByKey.get(a.key)?.name ?? a.key}
                        </span>
                        <span style={{ color: '#c7cbd1' }}> ← </span>
                      </span>
                    ))}
                    <span style={{ color: '#374151' }}>当前</span>
                  </div>
                );
              })()}
              {focusNode.netVia && (
                <div style={{ fontSize: 11, color: '#0F6E56', marginTop: 6, lineHeight: 1.6 }}>
                  网络位置（经宿主推导）：<br />
                  {focusNode.netVia.host}
                  {focusNode.netVia.switchName && ` → ${focusNode.netVia.switchName}`}
                </div>
              )}
            </div>
          ) : null}

          {totalFocus === 0 && focusNode && (
            <div className="mini-card">
              <div style={{ fontSize: 11.5, color: '#9ca3af', lineHeight: 1.8 }}>
                该 CI 在当前维度筛选下无平级关系。<br />
                可开启更多维度，或双击其它节点继续探索。
              </div>
            </div>
          )}

          {(Object.keys(AXIS_LABEL) as RelAxis[]).map(ax => {
            const list = focusGroups.get(ax);
            if (!list || list.length === 0) return null;
            return (
              <div key={ax} className="mini-card">
                <div style={{
                  fontSize: 11, fontWeight: 500, color: AXIS_COLOR[ax],
                  borderBottom: `1px solid ${AXIS_COLOR[ax]}33`, paddingBottom: 3, marginBottom: 5,
                }}>
                  {AXIS_LABEL[ax]}（{list.length}）
                </div>
                {list.map(item => (
                  <div
                    key={item.key}
                    onClick={() => centerOn(item.key)}
                    title={`${CLASS_LABEL[item.cls] ?? item.cls} · 点击以此为中心`}
                    style={{
                      fontSize: 11.5, padding: '3px 0 3px 3px', cursor: 'pointer',
                      color: '#374151', wordBreak: 'break-all', lineHeight: 1.45,
                    }}
                  >
                    <span style={{ color: item.exact ? '#5F5E5A' : '#c7cbd1', marginRight: 3 }}>
                      {item.exact ? '●' : '○'}
                    </span>
                    {item.name}
                    <span style={{ color: '#9ca3af', marginLeft: 4, fontSize: 10.5 }}>{item.relation}</span>
                  </div>
                ))}
              </div>
            );
          })}

          {!focusNode && (
            <div className="mini-card">
              <h4 style={{ marginBottom: 6, fontSize: 12.5 }}>怎么用</h4>
              <div style={{ fontSize: 11.5, color: '#6b7280', lineHeight: 1.9 }}>
                · 树从中心向右展开，点 −/+ 折叠分支<br />
                · <b>单击节点</b> → 右侧列出它的全部平级关系<br />
                · <b>双击节点</b> → 把它挪到中心重新展开<br />
                · 上方按维度过滤，看单一轴的完整链路<br />
                · 搜索 CI 名/IP 可快速定位
              </div>
            </div>
          )}

          {selNode && (
            <div className="mini-card">
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="btn" style={{ flex: 1, fontSize: 11.5 }} onClick={() => centerOn(selNode.key)}>
                  以此为中心
                </button>
                <button className="btn" style={{ fontSize: 11.5 }} onClick={() => toggleCollapse(selNode.key)}>
                  {collapsed.has(selNode.key) ? '展开' : '折叠'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
