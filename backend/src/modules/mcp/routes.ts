/**
 * MCP 模块路由入口。
 *
 * 主路由为 MCP Gateway（挂在 /api/v1/mcp）；
 * capabilitiesRouter 是能力注册表只读接口（挂在 /api/v1）。
 */

import mcpGatewayRouter from './services/gateway';
import capabilitiesRoutes from './routes/capabilitiesRoutes';

export default mcpGatewayRouter;
export const capabilitiesRouter = capabilitiesRoutes;
