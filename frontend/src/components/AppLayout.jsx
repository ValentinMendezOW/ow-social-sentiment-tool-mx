import { useState, useEffect, useCallback } from 'react'
import { Layout, Menu, DatePicker, Select, Alert } from 'antd'
import {
  DashboardOutlined, LineChartOutlined, MessageOutlined,
  SettingOutlined, SmileOutlined, HeatMapOutlined, BranchesOutlined,
  ApartmentOutlined, TeamOutlined, BulbOutlined, SwapOutlined,
  FundProjectionScreenOutlined, RadarChartOutlined, DotChartOutlined,
  DisconnectOutlined
} from '@ant-design/icons'
import { Outlet, useNavigate, useLocation } from 'react-router-dom'
import TopicFilterSidebar from './TopicFilterSidebar'
import HelpButton from './HelpButton'
import api, { onConnectionChange, isConnected } from '../api/client'

const { Header, Sider, Content } = Layout
const { RangePicker } = DatePicker

const menuItems = [
  { key: '/overview', icon: <DashboardOutlined />, label: 'Data Overview' },
  { key: '/analysis/trends', icon: <LineChartOutlined />, label: 'Trends' },
  { key: '/analysis/sentiment', icon: <SmileOutlined />, label: 'Sentiment & Rating' },
  { key: '/analysis/heatmap', icon: <HeatMapOutlined />, label: 'Heat Map' },
  { key: '/analysis/comention', icon: <BranchesOutlined />, label: 'Entity Co-Mention' },
  { key: '/analysis/drilldown', icon: <ApartmentOutlined />, label: 'Phrase Co-Mention' },
  { key: '/analysis/dimensions', icon: <RadarChartOutlined />, label: 'Dimensions' },
  { key: '/analysis/entities', icon: <TeamOutlined />, label: 'Entities' },
  { key: '/analysis/insights', icon: <BulbOutlined />, label: 'Insights' },
  { key: '/analysis/comparison', icon: <SwapOutlined />, label: 'Period Comparison' },
  { key: '/analysis/semantic-map', icon: <DotChartOutlined />, label: 'Semantic Map' },
  { key: '/posts', icon: <MessageOutlined />, label: 'Posts' },
  { key: '/dashboard', icon: <FundProjectionScreenOutlined />, label: 'Pipeline Dashboard' },
  { key: '/config', icon: <SettingOutlined />, label: 'Configuration' },
]

export default function AppLayout() {
  const navigate = useNavigate()
  const location = useLocation()
  const [filters, setFilters] = useState({ keyword: '', source: '', dateRange: null })
  const [selectedTopics, setSelectedTopics] = useState([])
  const [helpContext, setHelpContext] = useState({})  // { configTab, pipelinePhaseView }
  const [connected, setConnected] = useState(isConnected())
  useEffect(() => onConnectionChange(setConnected), [])
  const [projectId, setProjectIdLocal] = useState(() => {
    const saved = localStorage.getItem('selectedProjectId')
    return saved ? Number(saved) : null
  })
  const setProjectId = useCallback((id) => {
    setProjectIdLocal(id)
    if (id != null) localStorage.setItem('selectedProjectId', String(id))
    else localStorage.removeItem('selectedProjectId')
  }, [])
  const [projects, setProjects] = useState([])
  const [runId, setRunIdLocal] = useState(() => {
    const saved = localStorage.getItem('selectedRunId')
    return saved ? Number(saved) : null
  })
  const setRunId = useCallback((id) => {
    setRunIdLocal(id)
    if (id != null) localStorage.setItem('selectedRunId', String(id))
    else localStorage.removeItem('selectedRunId')
  }, [])
  const [runs, setRuns] = useState([])

  const refreshProjects = useCallback(() => {
    api.get('/projects').then(r => {
      const list = Array.isArray(r.data) ? r.data : []
      setProjects(list)
      if (!projectId && list.length > 0) setProjectId(list[0].id)
    }).catch(() => {})
  }, [projectId])

  useEffect(() => { refreshProjects() }, [])

  const refreshRuns = useCallback(() => {
    if (!projectId) return
    api.get('/jobs/analysis-runs', { params: { project_id: projectId } })
      .then(r => {
        const data = Array.isArray(r.data) ? r.data : []
        setRuns(data)
        const done = data.filter(run => run.status === 'done')
        // Keep saved runId if it exists in the list, otherwise default to latest
        const savedId = Number(localStorage.getItem('selectedRunId'))
        if (savedId && done.some(run => run.id === savedId)) {
          setRunId(savedId)
        } else {
          const latest = done.length > 0 ? done[done.length - 1] : null
          setRunId(latest?.id || null)
        }
      })
      .catch(() => { setRuns([]); setRunId(null) })
  }, [projectId])

  // Fetch runs when project changes
  useEffect(() => { refreshRuns() }, [refreshRuns])

  // Show topic sidebar on analysis pages (except Trends which has its own filters)
  const isAnalysisPage = location.pathname.startsWith('/analysis/') && !['/analysis/trends', '/analysis/sentiment', '/analysis/heatmap', '/analysis/comention', '/analysis/drilldown', '/analysis/dimensions', '/analysis/entities', '/analysis/insights', '/analysis/comparison'].includes(location.pathname)

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Header style={{
        background: '#fff', borderBottom: '3px solid #d4a843',
        display: 'flex', alignItems: 'center', padding: '0 24px', gap: 16
      }}>
        <h1 style={{ fontSize: 18, fontWeight: 700, margin: 0, whiteSpace: 'nowrap' }}>
          SOCIAL SENTIMENT DASHBOARD
        </h1>
        <Select
          value={projectId || undefined}
          onChange={v => { setProjectId(v); setRunId(null) }}
          style={{ width: 180 }}
          placeholder="Project"
          options={projects.map(p => ({ value: p.id, label: p.name }))}
        />
        <Select
          value={runId || undefined}
          onChange={setRunId}
          style={{ width: 200 }}
          placeholder="Analysis Run"
          allowClear
          disabled={!projectId}
          options={runs.filter(r => r.status === 'done').map(r => ({
            value: r.id, label: r.name,
          }))}
        />
        <div style={{ flex: 1 }} />
        <RangePicker
          style={{ width: 260 }}
          value={filters.dateRange}
          onChange={dates => setFilters(f => ({ ...f, dateRange: dates }))}
          allowClear
        />
      </Header>
      <Layout>
        <Sider width={220} style={{ background: '#fff' }}>
          <Menu
            mode="inline"
            selectedKeys={[location.pathname]}
            items={menuItems}
            onClick={({ key }) => navigate(key)}
            style={{ borderRight: 0, paddingTop: 8 }}
          />
        </Sider>
        <Content style={{ padding: 24, background: '#f5f5f5', minHeight: 280, display: 'flex', flexDirection: 'column', gap: 0 }}>
          {!connected && (
            <Alert
              type="error"
              showIcon
              icon={<DisconnectOutlined />}
              closable={false}
              message="Connection lost — the API server is unreachable. Data may be stale. The dashboard will auto-reconnect when the server is back."
              style={{ marginBottom: 12 }}
            />
          )}
          {filters.dateRange?.length === 2 && (
            <Alert
              type="warning"
              showIcon
              closable={false}
              message="Date filter active — showing only posts within the selected range. Pre-generated AI summaries and meta-analysis were computed on the full dataset."
              style={{ marginBottom: 12 }}
            />
          )}
          <div style={{ display: 'flex', gap: 16, flex: 1 }}>
          {isAnalysisPage && (
            <div style={{ width: 240, flexShrink: 0 }}>
              <TopicFilterSidebar
                projectId={projectId}
                runId={runId}
                selectedTopics={selectedTopics}
                onSelectedTopicsChange={setSelectedTopics}
              />
            </div>
          )}
          <div style={{ flex: 1, minWidth: 0 }}>
            <Outlet context={{ filters, setFilters, selectedTopics, projectId, setProjectId, runId, runs, refreshRuns, refreshProjects, setHelpContext, project: projects.find(p => p.id === projectId) || null }} />
          </div>
          </div>
        </Content>
      </Layout>
      <HelpButton configTab={helpContext.configTab} pipelinePhaseView={helpContext.pipelinePhaseView} />
    </Layout>
  )
}
