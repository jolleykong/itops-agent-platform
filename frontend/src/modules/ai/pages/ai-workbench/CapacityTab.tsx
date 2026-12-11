import { Alert, Card, Col, Empty, Row } from 'antd';
import { Database, Gauge } from 'lucide-react';
import type { WorkbenchSummary } from '../../workbenchApi';

export default function CapacityTab({ summary }: { summary?: WorkbenchSummary }) {
  const capacity = summary?.capacity;
  const fields = capacity?.fields ?? ['资源用量趋势', '预计写满时间', '扩缩容建议'];

  return (
    <div className="space-y-4">
      <Alert
        type="warning"
        showIcon
        message="容量感知暂未接入"
        description="cipipe 的容量字段尚未采集到 aiops。本页不展示 0 或趋势图，避免把“未采集”误读成“用量为零”。"
      />

      <Row gutter={[12, 12]}>
        {fields.map((field) => (
          <Col xs={24} md={8} key={field}>
            <Card size="small" className="h-full">
              <div className="flex items-center gap-2 mb-2">
                <Gauge className="w-4 h-4 text-text-secondary" />
                <span className="text-sm font-medium text-text-primary">{field}</span>
              </div>
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={<span className="text-xs text-text-secondary">容量字段未采集</span>}
              />
            </Card>
          </Col>
        ))}
      </Row>

      <Card size="small">
        <div className="flex items-start gap-3">
          <Database className="w-5 h-5 text-text-secondary mt-0.5" />
          <div className="text-sm text-text-secondary space-y-1">
            <p className="text-text-primary font-medium">接入前需要什么</p>
            <p>· cipipe 采集并对外提供容量字段（总量、已用、增长趋势、采集时间）。</p>
            <p>· aiops 侧只做读模型聚合，不在本页计算容量或生成建议。</p>
            <p>· 字段缺失时继续显示“未采集”，不使用 0 占位。</p>
            {capacity?.reason && <p className="text-xs">当前状态：{capacity.reason}</p>}
          </div>
        </div>
      </Card>
    </div>
  );
}
