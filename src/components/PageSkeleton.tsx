import './PageSkeleton.css';

/** Blank paper bars shown while a page's code downloads. */
export function PageSkeleton() {
  return (
    <div className="page-skeleton" role="status">
      <span className="visually-hidden">Loading page</span>
      <span className="page-skeleton-bar is-title" aria-hidden="true" />
      <span className="page-skeleton-bar is-block" aria-hidden="true" />
      <span className="page-skeleton-bar is-block" aria-hidden="true" />
    </div>
  );
}
