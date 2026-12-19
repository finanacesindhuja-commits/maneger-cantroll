import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import ManagerLogin from './page/ManagerLogin';
import Dashboard from './page/Dashboard';
import Collections from './page/Collections';
import Staffs from './page/Staffs';
import PendingCollections from './page/PendingCollections';
import GroupLoanAgreement from './page/GroupLoanAgreement';
import Savings from './page/Savings';
import Foreclosures from './page/Foreclosures';

function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Navigate to="/login" replace />} />
        <Route path="/login" element={<ManagerLogin />} />
        <Route path="/dashboard" element={<Dashboard />} />
        <Route path="/collections" element={<Collections />} />
        <Route path="/staffs" element={<Staffs />} />
        <Route path="/pending-collections" element={<PendingCollections />} />
        <Route path="/savings" element={<Savings />} />
        <Route path="/foreclosures" element={<Foreclosures />} />
        <Route path="/group-loan-agreement" element={<GroupLoanAgreement />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    </BrowserRouter>
  );
}

export default App;
