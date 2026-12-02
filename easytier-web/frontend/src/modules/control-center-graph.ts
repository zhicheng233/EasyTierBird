import type {
    AclPolicy,
    AclProtocolTarget,
    AclSelector,
    CentralNetworkMember,
    CentralNetworkSummary,
    GatewayInfo,
    NetworkGroup,
    NetworkRelaysInfo,
    TopologyInfo,
} from './api';

export type CanvasNodeKind = 'group' | 'peer' | 'policy' | 'subnet' | 'gateway' | 'network';
export type CanvasEdgeKind = 'allow' | 'deny' | 'membership' | 'p2p' | 'relay' | 'route';

export interface CanvasNode {
    id: string;
    kind: CanvasNodeKind;
    x: number;
    y: number;
    width: number;
    height: number;
    title: string;
    subtitle?: string;
    badge?: string;
    online?: boolean;
    action?: 'allow' | 'deny';
    expandable?: boolean;
    expanded?: boolean;
    groupId?: string;
    memberId?: string;
    ruleId?: string;
    networkId?: string;
    meta?: Record<string, unknown>;
}

export interface CanvasEdge {
    id: string;
    sourceId: string;
    targetId: string;
    kind: CanvasEdgeKind;
    path: string;
    label?: string;
    labelX?: number;
    labelY?: number;
}

export interface GraphResult {
    nodes: CanvasNode[];
    edges: CanvasEdge[];
    bounds: { width: number; height: number };
}

function estimateTextWidth(text: string, fontSize: number, isMono = false): number {
    let width = 0;
    for (const ch of text) {
        const code = ch.codePointAt(0) ?? 0;
        if (code >= 0x2e80) {
            width += fontSize * 1.02;
        } else if (isMono) {
            width += fontSize * 0.63;
        } else if (ch >= 'A' && ch <= 'Z') {
            width += fontSize * 0.72;
        } else if (ch === 'm' || ch === 'w' || ch === '@' || ch === '%') {
            width += fontSize * 0.82;
        } else if (ch === 'i' || ch === 'l' || ch === 'I' || ch === '.' || ch === ':' || ch === '/' || ch === ' ') {
            width += fontSize * 0.36;
        } else {
            width += fontSize * 0.60;
        }
    }
    return Math.ceil(width);
}

function measureCardWidth(opts: {
    title: string;
    subtitle?: string;
    badge?: string;
    online?: boolean;
    expandable?: boolean;
    minWidth?: number;
}): number {
    const titleWidth = (opts.online !== undefined ? 18 : 0) + estimateTextWidth(opts.title, 13, false);
    const subtitleWidth = opts.subtitle ? estimateTextWidth(opts.subtitle, 11.5, true) : 0;
    const bodyWidth = Math.max(titleWidth, subtitleWidth);
    const badgeWidth = opts.badge ? estimateTextWidth(opts.badge, 11, false) + 26 : 0;
    const expandWidth = opts.expandable ? 30 : 0;
    // padding(24) + icon(30) + gap(10) + body + extras + breathing room(16)
    const total = 24 + 30 + 10 + bodyWidth + badgeWidth + expandWidth + 16;
    return Math.min(460, Math.max(opts.minWidth ?? 200, Math.ceil(total)));
}

function measurePolicyWidth(title: string, badge?: string): number {
    const titleWidth = estimateTextWidth(title, 12.5, false);
    const badgeWidth = badge ? estimateTextWidth(badge, 10.5, true) + 22 : 0;
    // padding(24) + dot(8) + gaps(16) + title + badge + breathing(10)
    return Math.min(420, Math.max(148, Math.ceil(24 + 8 + 16 + titleWidth + badgeWidth + 10)));
}

function memberLabel(member: CentralNetworkMember): string {
    return member.hostname_override || member.alias || member.hostname || member.device_id.slice(0, 8);
}

function memberAddress(member: CentralNetworkMember): string {
    return member.runtime_virtual_ipv4 || member.virtual_ipv4 || member.allocated_ipv4 || 'DHCP';
}

function bezierPath(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    sameSideArcOffset = 88,
): { path: string; labelX: number; labelY: number } {
    const dx = x2 - x1;
    if (Math.abs(dx) < 24) {
        const cx = Math.max(x1, x2) + sameSideArcOffset;
        return {
            path: `M ${x1} ${y1} C ${cx} ${y1}, ${cx} ${y2}, ${x2} ${y2}`,
            labelX: Math.max(x1, x2) + sameSideArcOffset * 0.76,
            labelY: (y1 + y2) / 2,
        };
    }
    if (Math.abs(y1 - y2) <= 1) {
        const y = Math.round((y1 + y2) / 2);
        return {
            path: `M ${x1} ${y} L ${x2} ${y}`,
            labelX: (x1 + x2) / 2,
            labelY: y,
        };
    }
    const cx1 = x1 + dx * 0.48;
    const cx2 = x2 - dx * 0.48;
    return {
        path: `M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`,
        labelX: (x1 + x2) / 2,
        labelY: (y1 + y2) / 2,
    };
}

function formatProtocolBadge(protocols: AclProtocolTarget[]): string {
    if (!protocols || protocols.length === 0) return 'All';
    const first = protocols[0];
    const proto = first.protocol === 'any' ? 'All' : first.protocol.toUpperCase();
    const ports = first.ports?.length ? ` ${first.ports.slice(0, 2).join(',')}` : '';
    const suffix = protocols.length > 1 ? ` +${protocols.length - 1}` : '';
    return `${proto}${ports}${suffix}`.trim();
}

function selectorKey(sel: AclSelector): string {
    switch (sel.type) {
        case 'all':
            return 'all';
        case 'group':
            return `group:${sel.name}`;
        case 'member':
            return `member:${sel.member_id}`;
        case 'subnet':
            return `subnet:${sel.member_id}:${sel.cidrs.join(',')}`;
    }
}

function applySearchFilter(nodes: CanvasNode[], edges: CanvasEdge[], search: string): GraphResult {
    const q = search.trim().toLowerCase();
    let visibleNodes = nodes;
    let visibleEdges = edges;

    if (q) {
        const directMatches = new Set(
            nodes
                .filter(n => `${n.title} ${n.subtitle ?? ''} ${n.badge ?? ''}`.toLowerCase().includes(q))
                .map(n => n.id),
        );
        const keepNodes = new Set(directMatches);
        for (const edge of edges) {
            if (directMatches.has(edge.sourceId) || directMatches.has(edge.targetId)) {
                keepNodes.add(edge.sourceId);
                keepNodes.add(edge.targetId);
            }
        }
        visibleNodes = nodes.filter(n => keepNodes.has(n.id));
        visibleEdges = edges.filter(e => keepNodes.has(e.sourceId) && keepNodes.has(e.targetId));
    }

    let maxX = 860;
    let maxY = 420;
    for (const node of visibleNodes) {
        maxX = Math.max(maxX, node.x + node.width + 80);
        maxY = Math.max(maxY, node.y + node.height + 80);
    }
    for (const edge of visibleEdges) {
        if (edge.labelX != null) maxX = Math.max(maxX, edge.labelX + 120);
        if (edge.labelY != null) maxY = Math.max(maxY, edge.labelY + 60);
    }

    return {
        nodes: visibleNodes,
        edges: visibleEdges,
        bounds: { width: Math.ceil(maxX), height: Math.ceil(maxY) },
    };
}

export function buildGroupPolicyGraph(params: {
    members: CentralNetworkMember[];
    groups: NetworkGroup[];
    policy: AclPolicy;
    expandedGroupIds?: Set<string>;
    search?: string;
}): GraphResult {
    const { members, groups, policy, expandedGroupIds = new Set<string>(), search = '' } = params;
    const memberById = new Map(members.map(m => [m.member_id, m]));
    const groupByName = new Map(groups.map(g => [g.name, g]));

    const rules = policy.rules.length > 0
        ? policy.rules
        : [{
            id: '__default_policy__',
            name: 'Default',
            enabled: true,
            action: policy.default_action,
            sources: [{ type: 'all' } as AclSelector],
            destinations: [{ type: 'all' } as AclSelector],
            protocols: [{ protocol: 'any', ports: [], stateful: false } as AclProtocolTarget],
        }];

    const sourceOrder: string[] = [];
    const sourceSpecs = new Map<string, AclSelector>();
    const destOrder: string[] = [];
    const destSpecs = new Map<string, AclSelector>();

    const registerSource = (sel: AclSelector) => {
        const key = selectorKey(sel);
        if (!sourceSpecs.has(key)) {
            sourceOrder.push(key);
            sourceSpecs.set(key, sel);
        }
    };
    const registerDest = (sel: AclSelector) => {
        const key = selectorKey(sel);
        if (!destSpecs.has(key)) {
            destOrder.push(key);
            destSpecs.set(key, sel);
        }
    };

    for (const rule of rules) {
        for (const s of rule.sources) registerSource(s);
        for (const d of rule.destinations) registerDest(d);
    }

    // Ensure defined groups not yet referenced by any rule still appear on the canvas.
    for (const group of groups) {
        const key = `group:${group.name}`;
        if (!sourceSpecs.has(key) && !destSpecs.has(key)) {
            registerSource({ type: 'group', name: group.name });
        }
    }

    const makePeerNode = (id: string, memberId: string): CanvasNode => {
        const m = memberById.get(memberId);
        const title = m ? memberLabel(m) : memberId.slice(0, 8);
        const subtitle = m ? memberAddress(m) : '—';
        return {
            id,
            kind: 'peer',
            x: 0,
            y: 0,
            width: measureCardWidth({ title, subtitle, online: m?.online ?? false }),
            height: 60,
            title,
            subtitle,
            online: m?.online ?? false,
            memberId,
        };
    };

    const makeSelectorNode = (id: string, sel: AclSelector): CanvasNode => {
        if (sel.type === 'all') {
            const title = 'All Peers';
            const subtitle = `${members.length} Peers`;
            return {
                id,
                kind: 'group',
                x: 0,
                y: 0,
                width: measureCardWidth({ title, subtitle }),
                height: 60,
                title,
                subtitle,
                groupId: '__all__',
            };
        }
        if (sel.type === 'group') {
            const g = groupByName.get(sel.name);
            const count = g?.member_ids.length ?? 0;
            const expanded = Boolean(g && expandedGroupIds.has(g.id));
            const subtitle = `${count} Peers`;
            return {
                id,
                kind: 'group',
                x: 0,
                y: 0,
                width: measureCardWidth({ title: sel.name, subtitle, expandable: count > 0 }),
                height: 60,
                title: sel.name,
                subtitle,
                expandable: count > 0,
                expanded,
                groupId: g?.id,
                meta: { groupName: sel.name, memberIds: g?.member_ids ?? [] },
            };
        }
        if (sel.type === 'member') {
            return makePeerNode(id, sel.member_id);
        }
        const m = memberById.get(sel.member_id);
        const title = sel.cidrs.join(', ');
        const subtitle = m ? memberLabel(m) : sel.member_id.slice(0, 8);
        return {
            id,
            kind: 'subnet',
            x: 0,
            y: 0,
            width: measureCardWidth({ title, subtitle }),
            height: 60,
            title,
            subtitle,
            memberId: sel.member_id,
            meta: { cidrs: sel.cidrs },
        };
    };

    interface ColumnBlock {
        key: string;
        main: CanvasNode;
        children: CanvasNode[];
        blockHeight: number;
    }

    const NODE_GAP_Y = 24;
    const CHILD_GAP_Y = 16;

    const buildSideBlocks = (order: string[], specs: Map<string, AclSelector>, prefix: 'src' | 'dst'): ColumnBlock[] => {
        return order.map(key => {
            const sel = specs.get(key)!;
            const mainId = `${prefix}:${key}`;
            const main = makeSelectorNode(mainId, sel);
            const children: CanvasNode[] = [];
            if (sel.type === 'group' && main.expanded && main.groupId) {
                const group = groups.find(g => g.id === main.groupId);
                for (const mId of group?.member_ids ?? []) {
                    children.push(makePeerNode(`${mainId}:member:${mId}`, mId));
                }
            }
            const childrenHeight = children.length > 0
                ? children.length * 60 + (children.length - 1) * CHILD_GAP_Y
                : 0;
            const blockHeight = Math.max(main.height, childrenHeight);
            return { key, main, children, blockHeight };
        });
    };

    const leftBlocks = buildSideBlocks(sourceOrder, sourceSpecs, 'src');
    const rightBlocks = buildSideBlocks(destOrder, destSpecs, 'dst');
    const policyNodes: CanvasNode[] = rules.map(rule => {
        const badge = formatProtocolBadge(rule.protocols);
        return {
            id: `policy:${rule.id}`,
            kind: 'policy',
            x: 0,
            y: 0,
            width: measurePolicyWidth(rule.name, badge),
            height: 36,
            title: rule.name,
            badge,
            action: rule.action,
            ruleId: rule.id,
            meta: { rule },
        };
    });

    // Compute dynamic column widths and X positions:
    // [Left Expanded Peers] --(76px)--> [Source Groups] --(104px)--> [Policy Pills] --(104px)--> [Dest Groups] --(76px)--> [Right Expanded Peers]
    const leftChildMaxW = leftBlocks.flatMap(b => b.children).reduce((m, n) => Math.max(m, n.width), 0);
    const leftMainMaxW = leftBlocks.reduce((m, b) => Math.max(m, b.main.width), 200);
    const policyMaxW = policyNodes.reduce((m, n) => Math.max(m, n.width), 160);
    const rightMainMaxW = rightBlocks.reduce((m, b) => Math.max(m, b.main.width), 200);

    const START_X = 48;
    const MEM_GAP_X = 76;
    const FLOW_GAP_X = 104;

    const LEFT_CHILD_X = START_X;
    const LEFT_MAIN_X = leftChildMaxW > 0 ? LEFT_CHILD_X + leftChildMaxW + MEM_GAP_X : START_X;
    const POLICY_X = LEFT_MAIN_X + leftMainMaxW + FLOW_GAP_X;
    const RIGHT_MAIN_X = POLICY_X + policyMaxW + FLOW_GAP_X;
    const RIGHT_CHILD_X = RIGHT_MAIN_X + rightMainMaxW + MEM_GAP_X;

    const stackHeight = (blocks: ColumnBlock[]) =>
        blocks.reduce((sum, b) => sum + b.blockHeight, 0) + Math.max(0, blocks.length - 1) * NODE_GAP_Y;

    const POLICY_GAP_Y = 36;
    const leftTotalH = stackHeight(leftBlocks);
    const rightTotalH = stackHeight(rightBlocks);
    const policyTotalH = policyNodes.length * 36 + Math.max(0, policyNodes.length - 1) * POLICY_GAP_Y;
    const maxSpanH = Math.max(leftTotalH, rightTotalH, policyTotalH, 120);
    const TOP_PAD = 56;
    const centerY = TOP_PAD + maxSpanH / 2;

    const nodes: CanvasNode[] = [];
    const edges: CanvasEdge[] = [];
    const sourceNodeMap = new Map<string, CanvasNode>();
    const destNodeMap = new Map<string, CanvasNode>();

    // Layout left blocks (expanded member peers sit to the LEFT of the source group so policy curves never cross them)
    let curY = Math.round(centerY - leftTotalH / 2);
    for (const block of leftBlocks) {
        block.main.x = LEFT_MAIN_X;
        block.main.y = Math.round(curY + (block.blockHeight - block.main.height) / 2);
        nodes.push(block.main);
        sourceNodeMap.set(block.key, block.main);

        if (block.children.length > 0) {
            const cTotalH = block.children.length * 60 + (block.children.length - 1) * CHILD_GAP_Y;
            let cy = Math.round(curY + (block.blockHeight - cTotalH) / 2);
            for (const child of block.children) {
                child.x = LEFT_CHILD_X + (leftChildMaxW - child.width);
                child.y = cy;
                nodes.push(child);
                const curve = bezierPath(
                    child.x + child.width,
                    child.y + child.height / 2,
                    block.main.x,
                    block.main.y + block.main.height / 2,
                );
                edges.push({
                    id: `mem:${child.id}->${block.main.id}`,
                    sourceId: child.id,
                    targetId: block.main.id,
                    kind: 'membership',
                    path: curve.path,
                });
                cy += child.height + CHILD_GAP_Y;
            }
        }
        curY += block.blockHeight + NODE_GAP_Y;
    }

    // Layout right blocks (expanded member peers sit to the RIGHT of the destination group)
    curY = Math.round(centerY - rightTotalH / 2);
    for (const block of rightBlocks) {
        block.main.x = RIGHT_MAIN_X;
        block.main.y = Math.round(curY + (block.blockHeight - block.main.height) / 2);
        nodes.push(block.main);
        destNodeMap.set(block.key, block.main);

        if (block.children.length > 0) {
            const cTotalH = block.children.length * 60 + (block.children.length - 1) * CHILD_GAP_Y;
            let cy = Math.round(curY + (block.blockHeight - cTotalH) / 2);
            for (const child of block.children) {
                child.x = RIGHT_CHILD_X;
                child.y = cy;
                nodes.push(child);
                const curve = bezierPath(
                    block.main.x + block.main.width,
                    block.main.y + block.main.height / 2,
                    child.x,
                    child.y + child.height / 2,
                );
                edges.push({
                    id: `mem:${block.main.id}->${child.id}`,
                    sourceId: block.main.id,
                    targetId: child.id,
                    kind: 'membership',
                    path: curve.path,
                });
                cy += child.height + CHILD_GAP_Y;
            }
        }
        curY += block.blockHeight + NODE_GAP_Y;
    }

    // Layout center policy pills vertically centered
    let py = Math.round(centerY - policyTotalH / 2);
    policyNodes.forEach((policyNode, index) => {
        const rule = rules[index];
        policyNode.x = Math.round(POLICY_X + (policyMaxW - policyNode.width) / 2);
        policyNode.y = py;
        nodes.push(policyNode);

        const edgeKind: CanvasEdgeKind = rule.action === 'deny' ? 'deny' : 'allow';
        const pCenterY = policyNode.y + policyNode.height / 2;

        for (const s of rule.sources) {
            const srcNode = sourceNodeMap.get(selectorKey(s));
            if (!srcNode) continue;
            const curve = bezierPath(srcNode.x + srcNode.width, srcNode.y + srcNode.height / 2, policyNode.x, pCenterY);
            edges.push({
                id: `edge:${srcNode.id}->${policyNode.id}`,
                sourceId: srcNode.id,
                targetId: policyNode.id,
                kind: edgeKind,
                path: curve.path,
            });
        }

        for (const d of rule.destinations) {
            const dstNode = destNodeMap.get(selectorKey(d));
            if (!dstNode) continue;
            const curve = bezierPath(policyNode.x + policyNode.width, pCenterY, dstNode.x, dstNode.y + dstNode.height / 2);
            edges.push({
                id: `edge:${policyNode.id}->${dstNode.id}`,
                sourceId: policyNode.id,
                targetId: dstNode.id,
                kind: edgeKind,
                path: curve.path,
            });
        }

        py += policyNode.height + POLICY_GAP_Y;
    });

    return applySearchFilter(nodes, edges, search);
}

export function buildPeerTopologyGraph(params: {
    members: CentralNetworkMember[];
    topology?: TopologyInfo;
    relays?: NetworkRelaysInfo;
    search?: string;
}): GraphResult {
    const { members, topology, relays, search = '' } = params;
    const nodes: CanvasNode[] = [];
    const edges: CanvasEdge[] = [];

    const hasGateway = Boolean(topology?.gateway?.configured || relays?.gateway);

    const peerRows: Array<{
        member_id: string;
        device_id: string;
        title: string;
        subtitle: string;
        online: boolean;
        proxy_cidrs: string[];
        meta: Record<string, unknown>;
    }> = [];
    const seenMemberIds = new Set<string>();

    for (const m of members) {
        seenMemberIds.add(m.member_id);
        peerRows.push({
            member_id: m.member_id,
            device_id: m.device_id,
            title: memberLabel(m),
            subtitle: memberAddress(m),
            online: m.online,
            proxy_cidrs: m.proxy_cidrs ?? [],
            meta: { member: m },
        });
    }

    for (const tNode of topology?.nodes ?? []) {
        if (seenMemberIds.has(tNode.member_id)) continue;
        seenMemberIds.add(tNode.member_id);
        peerRows.push({
            member_id: tNode.member_id,
            device_id: tNode.device_id,
            title: tNode.hostname || tNode.device_id.slice(0, 8),
            subtitle: tNode.virtual_ipv4 || 'DHCP',
            online: tNode.online,
            proxy_cidrs: [],
            meta: { topologyNode: tNode },
        });
    }

    const gatewayTitle = 'Gateway Relay';
    const gatewaySubtitle = relays?.gateway || 'Controller Gateway';
    const gatewayBadge = (topology?.gateway?.relay_data ?? relays?.relay_data) ? 'Relay' : 'Signal';
    const gatewayWidth = hasGateway
        ? measureCardWidth({ title: gatewayTitle, subtitle: gatewaySubtitle, badge: gatewayBadge, online: topology?.gateway?.online ?? true })
        : 0;

    const START_X = 48;
    const PEER_X = hasGateway ? START_X + gatewayWidth + 124 : START_X;
    const PEER_HEIGHT = 60;
    const PEER_GAP_Y = 28;
    const TOP_Y = 56;

    const peerNodeMap = new Map<string, CanvasNode>();
    let maxPeerWidth = 200;

    // Single vertical peer column so Gateway -> Peer lines NEVER cross behind another peer card.
    peerRows.forEach((peer, idx) => {
        const width = measureCardWidth({ title: peer.title, subtitle: peer.subtitle, online: peer.online });
        maxPeerWidth = Math.max(maxPeerWidth, width);
        const node: CanvasNode = {
            id: `peer:${peer.member_id}`,
            kind: 'peer',
            x: PEER_X,
            y: TOP_Y + idx * (PEER_HEIGHT + PEER_GAP_Y),
            width,
            height: PEER_HEIGHT,
            title: peer.title,
            subtitle: peer.subtitle,
            online: peer.online,
            memberId: peer.member_id,
            meta: peer.meta,
        };
        nodes.push(node);
        peerNodeMap.set(peer.member_id, node);
    });

    // Deduplicate undirected pairs for cleaner canvas arcs while preserving direction metadata
    const uniqueLinks: Array<TopologyInfo['links'][number]> = [];
    const seenLinkPairs = new Set<string>();
    for (const link of topology?.links ?? []) {
        if (!peerNodeMap.has(link.source_member_id) || !peerNodeMap.has(link.target_member_id)) continue;
        const pairKey = [link.source_member_id, link.target_member_id].sort().join('::') + `::${link.kind}::${link.transport ?? ''}`;
        if (seenLinkPairs.has(pairKey)) continue;
        seenLinkPairs.add(pairKey);
        uniqueLinks.push(link);
    }

    if (hasGateway) {
        const firstPeer = peerRows.length > 0 ? peerNodeMap.get(peerRows[0].member_id)! : undefined;
        const lastPeer = peerRows.length > 0 ? peerNodeMap.get(peerRows[peerRows.length - 1].member_id)! : undefined;
        const midCenterY = firstPeer && lastPeer
            ? (firstPeer.y + firstPeer.height / 2 + lastPeer.y + lastPeer.height / 2) / 2
            : TOP_Y + PEER_HEIGHT / 2;
        const gatewayNode: CanvasNode = {
            id: 'gateway:hub',
            kind: 'gateway',
            x: START_X,
            y: Math.round(midCenterY - PEER_HEIGHT / 2),
            width: gatewayWidth,
            height: PEER_HEIGHT,
            title: gatewayTitle,
            subtitle: gatewaySubtitle,
            badge: gatewayBadge,
            online: topology?.gateway?.online ?? true,
            meta: { relays, gateway: topology?.gateway },
        };
        nodes.push(gatewayNode);

        // Connect gateway cleanly to every peer on the left edge (zero overlap)
        for (const peerNode of peerNodeMap.values()) {
            const curve = bezierPath(
                gatewayNode.x + gatewayNode.width,
                gatewayNode.y + gatewayNode.height / 2,
                peerNode.x,
                peerNode.y + peerNode.height / 2,
            );
            edges.push({
                id: `gw:${gatewayNode.id}->${peerNode.id}`,
                sourceId: gatewayNode.id,
                targetId: peerNode.id,
                kind: 'route',
                path: curve.path,
            });
        }
    }

    const peerCenterYs = [...peerNodeMap.values()].map(n => n.y + n.height / 2);
    // Draw peer-to-peer / relay links as clean right-side arcs with staggered lanes
    let maxArcRightX = PEER_X + maxPeerWidth;
    uniqueLinks.forEach((link, laneIdx) => {
        const src = peerNodeMap.get(link.source_member_id)!;
        const dst = peerNodeMap.get(link.target_member_id)!;
        const arcOffset = 92 + laneIdx * 48;
        const curve = bezierPath(
            src.x + src.width,
            src.y + src.height / 2,
            dst.x + dst.width,
            dst.y + dst.height / 2,
            arcOffset,
        );
        const collidesPeerRow = peerCenterYs.some(py => Math.abs(py - curve.labelY) < 16);
        const adjustedLabelY = collidesPeerRow ? curve.labelY - 18 : curve.labelY;
        maxArcRightX = Math.max(maxArcRightX, curve.labelX + 70);
        const transport = link.transport ? link.transport.toUpperCase() : link.kind.toUpperCase();
        const latency = link.latency_ms == null ? '—' : `${link.latency_ms} ms`;
        edges.push({
            id: `link:${src.id}->${dst.id}:${link.kind}:${laneIdx}`,
            sourceId: src.id,
            targetId: dst.id,
            kind: link.kind === 'relay' ? 'relay' : link.kind === 'p2p' ? 'p2p' : 'route',
            path: curve.path,
            label: `${transport} · ${latency}`,
            labelX: curve.labelX,
            labelY: adjustedLabelY,
        });
    });

    // Subnet routes sit cleanly in Column 2 to the right of any peer-link arc channel, aligned with their routing peer
    const SUBNET_X = maxArcRightX + 108;
    let nextMinSubnetY = TOP_Y;
    for (const peer of peerRows) {
        if (!peer.proxy_cidrs.length) continue;
        const peerNode = peerNodeMap.get(peer.member_id)!;
        for (const cidr of peer.proxy_cidrs) {
            const width = measureCardWidth({ title: cidr, subtitle: peer.title });
            const targetY = Math.max(nextMinSubnetY, peerNode.y);
            const subnetNode: CanvasNode = {
                id: `subnet:${peer.member_id}:${cidr}`,
                kind: 'subnet',
                x: SUBNET_X,
                y: targetY,
                width,
                height: PEER_HEIGHT,
                title: cidr,
                subtitle: peer.title,
                memberId: peer.member_id,
                meta: { cidr, peerName: peer.title },
            };
            nodes.push(subnetNode);
            nextMinSubnetY = targetY + PEER_HEIGHT + 24;

            const curve = bezierPath(
                peerNode.x + peerNode.width,
                peerNode.y + peerNode.height / 2,
                subnetNode.x,
                subnetNode.y + subnetNode.height / 2,
            );
            edges.push({
                id: `route:${peerNode.id}->${subnetNode.id}`,
                sourceId: peerNode.id,
                targetId: subnetNode.id,
                kind: 'route',
                path: curve.path,
            });
        }
    }

    return applySearchFilter(nodes, edges, search);
}

export function buildNetworksOverviewGraph(params: {
    networks: CentralNetworkSummary[];
    gatewayInfo?: GatewayInfo;
    search?: string;
}): GraphResult {
    const { networks, gatewayInfo, search = '' } = params;
    const nodes: CanvasNode[] = [];
    const edges: CanvasEdge[] = [];

    const CARD_HEIGHT = 64;
    const ROW_STEP = 88;
    const TOP_Y = 64;

    const hubTitle = 'EasyTier Controller';
    const hubSubtitle = gatewayInfo?.enabled ? (gatewayInfo.peer_url || 'Gateway Ready') : 'Direct / Manual';
    const hubBadge = gatewayInfo?.relay_data ? 'Relay' : 'Signal';
    const hubWidth = measureCardWidth({
        title: hubTitle,
        subtitle: hubSubtitle,
        badge: hubBadge,
        online: gatewayInfo?.enabled ?? true,
        minWidth: 240,
    });

    const firstCenterY = TOP_Y + CARD_HEIGHT / 2;
    const lastCenterY = networks.length > 0
        ? TOP_Y + (networks.length - 1) * ROW_STEP + CARD_HEIGHT / 2
        : firstCenterY;
    const hubY = Math.round((firstCenterY + lastCenterY) / 2 - CARD_HEIGHT / 2);

    const hubNode: CanvasNode = {
        id: 'controller:hub',
        kind: 'gateway',
        x: 56,
        y: hubY,
        width: hubWidth,
        height: CARD_HEIGHT,
        title: hubTitle,
        subtitle: hubSubtitle,
        badge: hubBadge,
        online: gatewayInfo?.enabled ?? true,
        meta: { gatewayInfo },
    };
    nodes.push(hubNode);

    const NET_X = hubNode.x + hubNode.width + 156;

    networks.forEach((network, index) => {
        const title = network.display_name || network.network_name;
        const subtitle = `${network.virtual_cidr || 'DHCP'} · ${network.networking_method}`;
        const badge = `${network.online_member_count}/${network.member_count}`;
        const width = measureCardWidth({
            title,
            subtitle,
            badge,
            online: network.online_member_count > 0,
            minWidth: 240,
        });
        const node: CanvasNode = {
            id: `network:${network.network_id}`,
            kind: 'network',
            x: NET_X,
            y: TOP_Y + index * ROW_STEP,
            width,
            height: CARD_HEIGHT,
            title,
            subtitle,
            badge,
            online: network.online_member_count > 0,
            networkId: network.network_id,
            meta: { network },
        };
        nodes.push(node);

        const curve = bezierPath(
            hubNode.x + hubNode.width,
            hubNode.y + hubNode.height / 2,
            node.x,
            node.y + node.height / 2,
        );
        edges.push({
            id: `net:${hubNode.id}->${node.id}`,
            sourceId: hubNode.id,
            targetId: node.id,
            kind: network.online_member_count > 0 ? 'allow' : 'route',
            path: curve.path,
            label: network.networking_method,
            labelX: curve.labelX,
            labelY: curve.labelY,
        });
    });

    return applySearchFilter(nodes, edges, search);
}
