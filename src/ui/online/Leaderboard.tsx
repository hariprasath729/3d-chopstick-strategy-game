import { useEffect, useState } from 'react';
import { api } from '../../online/api';
import { useOnline } from '../../online/online';
import { winRate, type Period, type RankRow, type Ranking } from '../../online/protocol';
import { Button, Choice } from '../controls';
import { Avatar, CountrySelect, Flag, OnlineDot, Panel, countryName } from './parts';

const PERIODS: { id: Period; name: string; when: string }[] = [
  { id: 'week', name: 'This week', when: 'this week' },
  { id: 'month', name: 'This month', when: 'this month' },
  { id: 'all', name: 'All time', when: 'yet' },
];

function Row({ r, mine }: { r: RankRow; mine: boolean }) {
  const rate = winRate(r.wins, r.losses);
  return (
    <tr data-mine={mine || undefined} data-top={r.rank <= 3 || undefined}>
      <td className="rank-place">{r.rank}</td>
      <th scope="row">
        <span className="rank-who">
          <Avatar of={r} />
          <span>
            <span className="rank-name">
              <span>{r.name}</span> <OnlineDot on={r.online} />
            </span>
            <span className="rank-from">
              <Flag code={r.country} />
              <span className="rank-country">{countryName(r.country)}</span>
              <span className="rank-more tnum">
                {r.losses} lost, {rate ?? 0}%, streak {r.best}
              </span>
            </span>
          </span>
        </span>
      </th>
      <td className="rank-main">{r.rating.toLocaleString('en')}</td>
      <td className="rank-main">{r.wins}</td>
      <td className="rank-wide">{r.losses}</td>
      <td className="rank-wide">{rate === null ? '' : `${rate}%`}</td>
      <td className="rank-wide">{r.best}</td>
    </tr>
  );
}

/** `where` is empty for the whole world, "friends", or a country code. */
export function Leaderboard({ onBack }: { onBack(): void }) {
  const { me } = useOnline();
  const [period, setPeriod] = useState<Period>('week');
  const [where, setWhere] = useState('');
  const [state, setState] = useState<{ data?: Ranking; error?: string }>({});
  const [tries, setTries] = useState(0);

  useEffect(() => {
    let here = true;
    setState((s) => ({ data: s.data }));
    const circle = where === 'friends' ? '&friends=1' : where && `&country=${where}`;
    api<Ranking>('GET', `/leaderboard?period=${period}${circle}`).then(
      (data) => here && setState({ data }),
      (e: Error) => here && setState({ error: e.message }),
    );
    return () => void (here = false);
  }, [period, where, tries]);

  const { data, error } = state;
  const listed = data?.rows.some((r) => r.id === me?.id);
  const { when } = PERIODS.find((p) => p.id === period)!;
  const nobody = where === 'friends' ? 'None of your friends has' : `Nobody${where ? ` in ${countryName(where)}` : ''} has`;

  return (
    <Panel title="LEADERBOARD" label="Global leaderboard" wide onBack={onBack}>
      <Choice strip hideLegend legend="Period" value={period} onChange={(p) => setPeriod(p)} options={PERIODS} />
      <div className="rank-filter">
        {me && (
          <Button className="quiet-button" aria-pressed={where === 'friends'} onClick={() => setWhere(where === 'friends' ? '' : 'friends')}>
            Friends
          </Button>
        )}
        {me && (
          <Button className="quiet-button" aria-pressed={where === me.country} onClick={() => setWhere(where === me.country ? '' : me.country)}>
            {countryName(me.country)}
          </Button>
        )}
        <CountrySelect aria-label="Region" everywhere="Worldwide" value={where === 'friends' ? '' : where} onChange={setWhere} />
      </div>
      <div className="rank-scroll">
        {error ? (
          <div className="empty">
            <p>{error}</p>
            <Button className="quiet-button" onClick={() => setTries(tries + 1)}>
              Try again
            </Button>
          </div>
        ) : !data ? (
          <p className="empty" role="status">
            Loading
          </p>
        ) : data.rows.length ? (
          <table className="rank-table">
            <thead>
              <tr>
                <th scope="col">Rank</th>
                <th scope="col">Player</th>
                <th scope="col">Rating</th>
                <th scope="col">Wins</th>
                <th scope="col" className="rank-wide">
                  Losses
                </th>
                <th scope="col" className="rank-wide">
                  Win rate
                </th>
                <th scope="col" className="rank-wide">
                  Best streak
                </th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <Row key={r.id} r={r} mine={r.id === me?.id} />
              ))}
              {data.me && !listed && <Row r={data.me} mine />}
            </tbody>
          </table>
        ) : (
          <p className="empty">
            {nobody} finished an online match {when}. Win one and first place is yours.
          </p>
        )}
      </div>
      <p className="rank-note">{period === 'all' ? 'Sorted by rating.' : 'Sorted by wins.'} Matches from Play online count, friend matches don’t.</p>
    </Panel>
  );
}
