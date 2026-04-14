import { lazy, Suspense } from 'react'
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom'
import { ConfigProvider, Spin } from 'antd'
import AppLayout from './components/AppLayout'

const Overview = lazy(() => import('./pages/Overview'))
const Trends = lazy(() => import('./pages/Trends'))
const Sentiment = lazy(() => import('./pages/Sentiment'))
const CoMention = lazy(() => import('./pages/CoMention'))
const CoMentionDrilldown = lazy(() => import('./pages/CoMentionDrilldown'))
const Dimensions = lazy(() => import('./pages/Dimensions'))
const HeatMap = lazy(() => import('./pages/HeatMap'))
const Entities = lazy(() => import('./pages/Entities'))
const Insights = lazy(() => import('./pages/Insights'))
const PeriodComparison = lazy(() => import('./pages/PeriodComparison'))
const Posts = lazy(() => import('./pages/Posts'))
const Config = lazy(() => import('./pages/Config'))
const Dashboard = lazy(() => import('./pages/Dashboard'))
const SemanticMap = lazy(() => import('./pages/SemanticMap'))

const theme = {
  token: {
    colorPrimary: '#d4a843',
    borderRadius: 6,
  },
}

const PageLoader = <div style={{ display: 'flex', justifyContent: 'center', padding: 80 }}><Spin size="large" /></div>

export default function App() {
  return (
    <ConfigProvider theme={theme}>
      <Router>
        <Suspense fallback={PageLoader}>
          <Routes>
            <Route path="/" element={<AppLayout />}>
              <Route index element={<Navigate to="/overview" replace />} />
              <Route path="overview" element={<Overview />} />
              <Route path="analysis/trends" element={<Trends />} />
              <Route path="analysis/sentiment" element={<Sentiment />} />
              <Route path="analysis/heatmap" element={<HeatMap />} />
              <Route path="analysis/comention" element={<CoMention />} />
              <Route path="analysis/drilldown" element={<CoMentionDrilldown />} />
              <Route path="analysis/dimensions" element={<Dimensions />} />
              <Route path="analysis/entities" element={<Entities />} />
              <Route path="analysis/insights" element={<Insights />} />
              <Route path="analysis/comparison" element={<PeriodComparison />} />
              <Route path="analysis/semantic-map" element={<SemanticMap />} />
              <Route path="posts" element={<Posts />} />
              <Route path="dashboard" element={<Dashboard />} />
              <Route path="config" element={<Config />} />
            </Route>
          </Routes>
        </Suspense>
      </Router>
    </ConfigProvider>
  )
}
