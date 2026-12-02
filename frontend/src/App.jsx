import { Routes, Route } from 'react-router-dom';
import Header from './components/Header.jsx';
import Footer from './components/Footer.jsx';
import Home from './pages/Home.jsx';
import Summary from './pages/Summary.jsx';

function App() {
  return (
    <div className="flex min-h-screen flex-col bg-base">
      <Header />
      <main className="flex-1">
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/summary" element={<Summary />} />
        </Routes>
      </main>
      <Footer />
    </div>
  );
}

export default App;
