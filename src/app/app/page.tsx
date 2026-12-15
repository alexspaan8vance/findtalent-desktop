import { redirect } from 'next/navigation';

/** /app has no page of its own (it gave "Page not found"); send to projects. */
export default function AppIndexPage(): never {
  redirect('/app/projects');
}
