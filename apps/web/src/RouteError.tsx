import { Link } from 'react-router';

export function RouteError({ message }: { message: string }) {
  return <div className="card">
    <p className="error" role="alert">{message}</p>
    <Link className="nav-link" to="/patients">Back to patients</Link>
  </div>;
}
