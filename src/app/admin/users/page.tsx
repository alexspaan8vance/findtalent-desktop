import { prisma } from '@/lib/db';
import { availableCredits } from '@/lib/credits';
import { CreditOps } from './credit-ops';

export default async function AdminUsersPage() {
  const users = await prisma.user.findMany({
    orderBy: { createdAt: 'desc' },
    take: 100,
    // Credits hangen sinds 2026-09-01 aan de organisatie; de kolom toont dus
    // het TEAMsaldo van deze gebruiker, niet een persoonlijk potje.
    include: {
      organization: {
        select: { creditsBalance: true, purchasedCredits: true },
      },
    },
  });

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold text-zinc-900">Users</h1>
      <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-zinc-50 text-left text-xs uppercase tracking-wide text-zinc-500">
              <th className="px-4 py-3">Email</th>
              <th className="px-4 py-3">Role</th>
              <th className="px-4 py-3">Verified</th>
              <th className="px-4 py-3">Credits</th>
              <th className="px-4 py-3">Joined</th>
              <th className="px-4 py-3">Credit ops</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {users.map((u) => (
              <tr key={u.id} className="align-top">
                <td className="px-4 py-3 text-zinc-900">{u.email}</td>
                <td className="px-4 py-3 text-zinc-700">{u.role}</td>
                <td className="px-4 py-3 text-zinc-700">
                  {u.emailVerifiedAt ? 'yes' : 'no'}
                </td>
                <td className="px-4 py-3 text-zinc-700">
                  {u.organization ? availableCredits(u.organization) : 0}
                  <span className="ml-1 text-xs text-zinc-400">
                    ({u.organization?.creditsBalance ?? 0}+{u.organization?.purchasedCredits ?? 0})
                  </span>
                </td>
                <td className="px-4 py-3 text-zinc-500">
                  {new Date(u.createdAt).toLocaleDateString()}
                </td>
                <td className="px-4 py-3">
                  <CreditOps userId={u.id} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
