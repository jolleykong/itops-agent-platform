import { createElement, lazy } from 'react';
import { Navigate } from 'react-router-dom';

const DataCenterManage = lazy(() => import('./pages/DataCenterManage'));
const DataRoom = lazy(() => import('./pages/DataRoom'));

export const dcRoutes = [
  { path: 'dc-manage', element: DataCenterManage },
  { path: 'data-room', element: DataRoom },
  // CMDB 看板已并入资源工作台（2026-12-07）：旧链接重定向到第三个 tab
  {
    path: 'cmdb-topology',
    element: createElement(Navigate, { to: '/workbench?tab=topology', replace: true }),
  },
];
