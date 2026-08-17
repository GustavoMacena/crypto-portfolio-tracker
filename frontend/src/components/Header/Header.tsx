import { useAuth } from "../../contexts/AuthContext";
import "./Header.css";

export function Header() {
  const { user, logout } = useAuth();

  return (
    <header className="app-header">
      <div className="app-header__brand">
        <span className="app-header__logo">◎</span>
        <span>Crypto Portfolio Tracker</span>
      </div>
      <div className="app-header__user">
        {user && <span className="app-header__user-name">{user.name}</span>}
        <button className="app-header__logout" onClick={logout} type="button">
          Sair
        </button>
      </div>
    </header>
  );
}
