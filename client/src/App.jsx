import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Home,
  Radio,
  Trophy,
  Target,
  Bot,
  ArrowLeft,
  Menu,
  X,
  ChevronRight,
} from 'lucide-react';
import './App.css';

// Dev server (:5173) talks to the local backend; production builds use
// the same origin they're served from, so the deployed site works on
// any domain (and phones) without hardcoded hosts.
const API =
  import.meta.env.VITE_API_URL ||
  (import.meta.env.DEV ? 'http://localhost:3000' : window.location.origin);
const WS_URL = `${API.replace(/^http/, 'ws')}/ws`;

function authHeaders() {
  const token = localStorage.getItem('token');
  return token ? { Authorization: `Bearer ${token}` } : {};
}

const BUCKETS = ['0-5', '6-10', '11+'];

const REACTION_EMOJIS = ['🔥', '😮', '💯', '🙌', '😂'];

const MILESTONE_RUNS = [25, 50, 75, 100];
const MILESTONE_LABEL = {
  25: 'Quarter-century',
  50: 'Fifty',
  75: 'Seventy-five',
  100: 'Century',
};

const WICKET_TEXT = {
  bowled: 'is bowled',
  caught: 'is caught',
  lbw: 'is lbw',
  stumped: 'is stumped',
  hit_wicket: 'is out hit wicket',
  run_out: 'is run out',
};

// ISO 3166-1 alpha-2 codes for flagcdn.com. West Indies has no flag —
// it is a regional side, not a country.
const TEAM_FLAGS = {
  Afghanistan: 'af',
  Australia: 'au',
  Bangladesh: 'bd',
  England: 'gb-eng',
  India: 'in',
  'New Zealand': 'nz',
  Pakistan: 'pk',
  'South Africa': 'za',
  'Sri Lanka': 'lk',
};

const MATCH_TABS = [
  { id: 'commentary', label: 'Commentary' },
  { id: 'scorecard', label: 'Scorecard' },
  { id: 'predictions', label: 'Predictions' },
  { id: 'leaderboard', label: 'Leaderboard' },
  { id: 'ai', label: 'Ask AI' },
  { id: 'chat', label: 'Fan Chat' },
];

const AI_SUGGESTIONS = [
  'What is the current match situation?',
  'Predict the final score.',
  'Explain the current run rate.',
  'Who is the most impactful player?',
];

function TeamFlag({ name }) {
  const code = TEAM_FLAGS[name];
  if (!code) return null;
  return (
    <img
      className="team-flag"
      src={`https://flagcdn.com/w80/${code}.png`}
      srcSet={`https://flagcdn.com/w40/${code}.png 40w, https://flagcdn.com/w80/${code}.png 80w`}
      sizes="22px"
      alt=""
      loading="lazy"
      draggable={false}
    />
  );
}

// Homepage card for one live match. `detail` is the /api/matches/:id
// payload (scoreboard + match row) — null while it is still loading.
function MatchCard({ match, detail, isFavorite, onOpen }) {
  const live = (detail?.match?.status || match.status) === 'live';
  const scoreboard = detail?.scoreboard;

  function teamRow(team) {
    const inn = scoreboard?.innings?.find(
      (i) => i.battingTeam === team
    );
    if (!inn) {
      return { score: '—', meta: scoreboard ? 'yet to bat' : '' };
    }
    return {
      score: `${inn.runs}/${inn.wickets}`,
      meta: inn.complete
        ? 'Inn completed'
        : `${inn.oversText} ov · RR ${inn.runRate}`,
    };
  }

  return (
    <article className={`match-card ${live ? 'is-live' : ''}`}>
      <div className="mc-top">
        <span className={`mc-badge ${live ? 'live' : ''}`}>
          {live && <span className="mc-dot" />}
          {live ? 'LIVE' : 'ENDED'}
        </span>
        {isFavorite && <span className="mc-fav" title="Your team">★</span>}
      </div>

      <button className="mc-body" onClick={onOpen}>
        {[match.team1, match.team2].map((team) => {
          const row = detail ? teamRow(team) : null;
          return (
            <div className="mc-team" key={team}>
              <span className="mc-flag">
                <TeamFlag name={team} />
              </span>
              <span className="mc-name">{team}</span>
              {row ? (
                <>
                  <span className="mc-score">{row.score}</span>
                  <span className="mc-meta">{row.meta}</span>
                </>
              ) : (
                <span className="mc-score mc-skel" />
              )}
            </div>
          );
        })}
      </button>

      <button className="mc-open" onClick={onOpen}>
        View match <ChevronRight size={14} />
      </button>
    </article>
  );
}

function App() {
  const [balls, setBalls] = useState([]);
  const [matches, setMatches] = useState([]);
  const [selectedMatchId, setSelectedMatchId] = useState(
    () => localStorage.getItem('kb_match') || 'demo'
  );
  const [connection, setConnection] = useState('Connecting');
  const [chatMessages, setChatMessages] = useState([]);
  const [chatText, setChatText] = useState('');
  const [chatStatus, setChatStatus] = useState('');
  const [user, setUser] = useState(null);
  const [authMode, setAuthMode] = useState('login');
  const [authOpen, setAuthOpen] = useState(false);
  const [authName, setAuthName] = useState('');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authStatus, setAuthStatus] = useState('');
  const [leaderboard, setLeaderboard] = useState([]);
  const [predBucket, setPredBucket] = useState('0-5');
  const [predStatus, setPredStatus] = useState('');
  const [askQuestion, setAskQuestion] = useState('');
  const [askAnswer, setAskAnswer] = useState('');
  const [askStatus, setAskStatus] = useState('');
  const [matchDetail, setMatchDetail] = useState(null);
  const [scorecard, setScorecard] = useState(null);
  const [matchEnd, setMatchEnd] = useState(null);
  const [feedPaused, setFeedPaused] = useState(false);
  const [playerModal, setPlayerModal] = useState(null);
  const [wagon, setWagon] = useState(null);
  const [matchReport, setMatchReport] = useState(null);
  const [celebration, setCelebration] = useState(null);
  const [milestones, setMilestones] = useState([]);
  const [reactions, setReactions] = useState({});
  const [floaters, setFloaters] = useState([]);
  const [pushBusy, setPushBusy] = useState(false);
  const [alertsOn, setAlertsOn] = useState(
    () => localStorage.getItem('kb_push') === '1'
  );
  const [view, setView] = useState(() =>
    localStorage.getItem('kb_view') === 'match' ? 'match' : 'home'
  );
  const [activeTab, setActiveTab] = useState('commentary');
  const [navOpen, setNavOpen] = useState(false);
  const [homeScores, setHomeScores] = useState({});

  // Restore session from stored token.
  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!token) return;

    fetch(`${API}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (data?.user) setUser(data.user);
        else localStorage.removeItem('token');
      })
      .catch(() => localStorage.removeItem('token'));
  }, []);

  const selectedRef = useRef(selectedMatchId);
  useEffect(() => {
    selectedRef.current = selectedMatchId;
  }, [selectedMatchId]);

  // Match-moment UI (celebrations, milestone toasts) only makes sense
  // while a match is open — the socket keeps running on the homepage
  // so scores stay fresh, but nothing should pop up there.
  const viewRef = useRef(view);
  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  // Poll the match list so finished matches are swapped for live ones.
  useEffect(() => {
    async function fetchMatches() {
      try {
        const response = await fetch(`${API}/api/matches`);
        const data = await response.json();

        if (response.ok) {
          const list = data.matches;
          setMatches(list);

          if (
            list.length > 0 &&
            !list.some((match) => match.id === selectedRef.current)
          ) {
            selectMatch(list[0].id);
          }
        }
      } catch (error) {
        console.error('Failed to fetch matches:', error);
      }
    }

    fetchMatches();
    const timer = setInterval(fetchMatches, 20000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Homepage match cards need each match's scoreboard — the list
  // endpoint only carries ids/team names, so fetch details per match
  // while the home view is visible.
  useEffect(() => {
    if (view !== 'home' || matches.length === 0) return;
    let disposed = false;

    async function loadScores() {
      const entries = await Promise.all(
        matches.map(async (match) => {
          try {
            const response = await fetch(
              `${API}/api/matches/${match.id}`
            );
            if (!response.ok) return null;
            return [match.id, await response.json()];
          } catch {
            return null;
          }
        })
      );
      if (disposed) return;
      const map = {};
      for (const entry of entries) {
        if (entry) map[entry[0]] = entry[1];
      }
      setHomeScores(map);
    }

    loadScores();
    const timer = setInterval(loadScores, 15000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [view, matches]);

  // Scoreboard detail + scorecard, refreshed on an interval.
  async function loadMatchDetail() {
    if (!selectedMatchId) return;

    try {
      const [detailResponse, cardResponse] = await Promise.all([
        fetch(`${API}/api/matches/${selectedMatchId}`),
        fetch(`${API}/api/matches/${selectedMatchId}/scorecard`),
      ]);

      if (detailResponse.ok) {
        const detail = await detailResponse.json();
        setMatchDetail(detail);

        // Fetch the AI report once the match is completed.
        if (detail.match?.status === 'completed') {
          fetch(`${API}/api/matches/${selectedMatchId}/report`)
            .then((r) => (r.ok ? r.json() : null))
            .then((data) => {
              if (data?.report) {
                setMatchReport({
                  matchId: selectedMatchId,
                  report: data.report,
                  mom: data.mom,
                });
              }
            })
            .catch(() => {});
        } else {
          setMatchReport(null);
        }
      }

      if (cardResponse.ok) {
        const data = await cardResponse.json();
        setScorecard(data.scorecard);
      }
    } catch (error) {
      console.error('Failed to load match detail:', error);
    }
  }

  // Load chat history and leaderboard whenever the match changes.
  useEffect(() => {
    if (!selectedMatchId) return;

    async function loadMatchData() {
      try {
        const [chatResponse, boardResponse, reactResponse] =
          await Promise.all([
            fetch(`${API}/api/matches/${selectedMatchId}/chat`),
            fetch(`${API}/api/matches/${selectedMatchId}/leaderboard`),
            fetch(`${API}/api/matches/${selectedMatchId}/reactions`),
          ]);

        if (chatResponse.ok) {
          const data = await chatResponse.json();
          setChatMessages(data.messages);
        }

        if (boardResponse.ok) {
          const data = await boardResponse.json();
          setLeaderboard(data.leaderboard);
        }

        if (reactResponse.ok) {
          const data = await reactResponse.json();
          setReactions(data.reactions || {});
        }
      } catch (error) {
        console.error('Failed to load match data:', error);
      }
    }

    loadMatchDetail();
    loadMatchData();
    const timer = setInterval(loadMatchDetail, 15000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedMatchId]);

  // Keep milestone baselines aligned with the authoritative scorecard so
  // batters who scored before we connected don't retrigger milestones.
  useEffect(() => {
    if (!scorecard?.batsmen) return;
    for (const b of scorecard.batsmen) {
      let entry = batterFormRef.current.get(b.name);
      if (!entry) {
        entry = { runs: 0, hit: new Set() };
        batterFormRef.current.set(b.name, entry);
      }
      entry.runs = Math.max(entry.runs, Number(b.runs) || 0);
      for (const t of MILESTONE_RUNS) {
        if (entry.runs >= t) entry.hit.add(t);
      }
    }
  }, [scorecard]);

  // Load recent deliveries over REST (used on match change and resync).
  async function loadBalls() {
    try {
      const response = await fetch(
        `${API}/api/matches/${selectedMatchId}/balls?tail=200`
      );
      const data = await response.json();

      if (response.ok) {
        setBalls(data.balls);
        const maxSeq = (data.balls || []).reduce(
          (max, ball) => Math.max(max, Number(ball.seq) || 0),
          0
        );
        lastSeqRef.current = Math.max(lastSeqRef.current, maxSeq);
      }
    } catch (error) {
      console.error('Failed to load balls:', error);
    }
  }

  useEffect(() => {
    loadBalls();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedMatchId]);

  const lastSeqRef = useRef(0);
  const seenSeqsRef = useRef(new Set());
  const audioCtxRef = useRef(null);
  const floaterIdRef = useRef(0);
  const milestoneIdRef = useRef(0);
  const batterFormRef = useRef(new Map());
  const hatTrickRef = useRef({ bowler: null, count: 0 });
  const overRef = useRef({ key: '', runs: 0, wkts: 0 });

  // Browsers block audio until the first user gesture — resume the
  // shared context on interaction so celebration sounds can play.
  useEffect(() => {
    const unlock = () => {
      const ctx = audioCtxRef.current;
      if (ctx && ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  useEffect(() => {
    lastSeqRef.current = 0;
    seenSeqsRef.current = new Set();
    batterFormRef.current = new Map();
    hatTrickRef.current = { bowler: null, count: 0 };
    overRef.current = { key: '', runs: 0, wkts: 0 };
    setMilestones([]);
    setFloaters([]);
    let ws;
    let retry = 0;
    let disposed = false;

    function connect() {
      if (disposed) return;

      ws = new WebSocket(
        `${WS_URL}?matchId=${selectedMatchId}&since=${lastSeqRef.current}`
      );

      ws.onopen = () => {
        retry = 0;
        setConnection('Live');
      };

      ws.onmessage = (event) => {
        const data = JSON.parse(event.data);

        // The server sends ball fields flat on the message. Note that
        // `ball` is also a field name (balls-in-over), so only treat it
        // as a nested payload when it's actually an object.
        if (data.type === 'ball') {
          const ball =
            data.ball && typeof data.ball === 'object' ? data.ball : data;
          lastSeqRef.current = Math.max(
            lastSeqRef.current,
            Number(ball.seq) || 0
          );

          // React to only genuinely live deliveries — replayed
          // catch-up balls and REST-healed history stay quiet.
          const isFresh =
            !data.replay && !seenSeqsRef.current.has(ball.seq);
          if (isFresh) {
            seenSeqsRef.current.add(ball.seq);
            const inMatchView = viewRef.current === 'match';
            const bigMoment = checkMilestones(ball);
            const isSix = ball.sixes === true || batRuns(ball) === 6;
            const isFour =
              !isSix && (ball.fours === true || batRuns(ball) === 4);
            if (inMatchView && document.visibilityState === 'visible') {
              if (bigMoment) {
                setCelebration(bigMoment);
                playCelebrationSound(bigMoment.kind);
              } else if (ball.wicket) {
                const kindText =
                  WICKET_TEXT[ball.wicketKind ?? ball.wicket_type] ||
                  'is out';
                setCelebration({
                  kind: 'wicket',
                  key: `${ball.seq}-${Date.now()}`,
                  title: 'WICKET!',
                  sub: `${ball.outBatter ?? ball.out_batter ?? ball.batsman} ${kindText} — ${ball.bowler} has the breakthrough`,
                });
                playCelebrationSound('wicket');
              } else if (isSix || isFour) {
                setCelebration({
                  kind: isSix ? 'six' : 'four',
                  seq: ball.seq,
                  batsman: ball.batsman,
                  key: `${ball.seq}-${Date.now()}`,
                  title: isSix ? 'SIX!' : 'FOUR!',
                  sub: isSix
                    ? `${ball.batsman} launches it into the stands`
                    : `${ball.batsman} threads it through the covers`,
                });
                playCelebrationSound(isSix ? 'six' : 'four');
              }
            }
          }

          setBalls((previous) => {
            const exists = previous.some(
              (item) => item.seq === ball.seq
            );

            if (exists) return previous;

            return [...previous, ball].sort(
              (a, b) => a.seq - b.seq
            );
          });
        }

        if (data.type === 'ai_commentary') {
          setBalls((previous) =>
            previous.map((ball) =>
              ball.seq === data.seq
                ? { ...ball, commentary: data.text }
                : ball
            )
          );
        }

        if (data.type === 'resync') {
          loadBalls();
          loadMatchDetail();
        }

        if (data.type === 'chat') {
          setChatMessages((previous) => {
            const exists = previous.some(
              (item) => item.id === data.message.id
            );

            if (exists) return previous;

            return [...previous, data.message];
          });
        }

        if (data.type === 'leaderboard') {
          setLeaderboard(data.leaderboard || []);
        }

        if (data.type === 'reactions') {
          setReactions((previous) => ({
            ...previous,
            [data.seq]: data.reactions,
          }));
          if (data.emoji) {
            const id = ++floaterIdRef.current;
            setFloaters((previous) => [
              ...previous.slice(-8),
              { id, seq: data.seq, emoji: data.emoji },
            ]);
            setTimeout(() => {
              setFloaters((previous) =>
                previous.filter((f) => f.id !== id)
              );
            }, 1400);
          }
        }

        if (data.type === 'over_scored' || data.type === 'innings_summary') {
          loadMatchDetail();
        }

        if (data.type === 'match_end') {
          setMatchEnd(data);
          loadMatchDetail();
        }
      };

      ws.onclose = () => {
        if (disposed) return;
        setConnection('Reconnecting');
        retry += 1;
        setTimeout(connect, Math.min(5000, 500 * 2 ** retry));
      };

      ws.onerror = () => {
        try {
          ws.close();
        } catch {
          // ignore
        }
      };
    }

    connect();

    // Safety net: REST refresh keeps the feed correct even if a socket
    // silently stalls.
    const healTimer = setInterval(loadBalls, 20000);

    return () => {
      disposed = true;
      clearInterval(healTimer);
      if (ws) ws.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedMatchId]);

  // Short synthesized stingers — no audio assets needed. Silent no-op
  // until the browser lets us make a sound (post-gesture).
  function playCelebrationSound(kind) {
    try {
      if (!audioCtxRef.current) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        audioCtxRef.current = new Ctx();
      }
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
        return;
      }
      const now = ctx.currentTime;
      const big = ['six', 'century', 'hat-trick'].includes(kind);
      const notes =
        kind === 'century'
          ? [523.25, 659.25, 783.99, 1046.5, 1318.51]
          : kind === 'wicket'
            ? [196.0, 155.56, 130.81]
            : big
              ? [523.25, 659.25, 783.99, 1046.5]
              : [329.63, 392.0];
      const step = kind === 'wicket' ? 0.12 : 0.09;
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = kind === 'wicket' ? 'sawtooth' : big ? 'square' : 'triangle';
        osc.frequency.value = freq;
        const t = now + i * step;
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.18, t + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.32);
      });
    } catch {
      // Audio is a nicety — never break the feed for it.
    }
  }

  function pushMilestone(text) {
    if (viewRef.current !== 'match') return;
    const id = ++milestoneIdRef.current;
    setMilestones((previous) => [...previous.slice(-3), { id, text }]);
    setTimeout(() => {
      setMilestones((previous) =>
        previous.filter((m) => m.id !== id)
      );
    }, 4200);
  }

  // Watches each live ball for milestone moments. Returns a celebration
  // object for the big ones (century, hat-trick); everything else
  // becomes a toast.
  function checkMilestones(ball) {
    const legal = ball.is_legal ?? ball.legal;
    const bat = batRuns(ball);
    const extras = Number(ball.extras ?? 0);

    if (legal) {
      // Over tracker — evaluates the finished over when the number rolls.
      const key = `${ball.innings}:${ball.over}`;
      if (overRef.current.key && overRef.current.key !== key) {
        const prev = overRef.current;
        if (prev.runs >= 15) {
          pushMilestone(`Blistering over — ${prev.runs} runs!`);
        } else if (prev.wkts >= 2) {
          pushMilestone(`${prev.wkts} wickets in that over!`);
        }
      }
      if (overRef.current.key !== key) {
        overRef.current = { key, runs: 0, wkts: 0 };
      }
      overRef.current.runs += bat + extras;
      if (ball.wicket) overRef.current.wkts += 1;

      // Hat-trick — three wickets on consecutive legal deliveries.
      const bowler = ball.bowler;
      if (bowler) {
        if (hatTrickRef.current.bowler !== bowler) {
          hatTrickRef.current = { bowler, count: 0 };
        }
        if (ball.wicket) {
          hatTrickRef.current.count += 1;
          if (hatTrickRef.current.count === 3) {
            hatTrickRef.current.count = 0;
            return {
              kind: 'hat-trick',
              key: `m-${ball.seq}-${Date.now()}`,
              title: 'HAT-TRICK!',
              sub: `${bowler} removes three in three`,
            };
          }
        } else {
          hatTrickRef.current.count = 0;
        }
      }
    }

    // Batting milestones — runs are synced with the scorecard so players
    // who scored before we connected don't retrigger old milestones.
    const batter = ball.batsman;
    const isWide = (ball.extra_type ?? ball.extraType) === 'wide';
    if (batter && !isWide) {
      let entry = batterFormRef.current.get(batter);
      if (!entry) {
        entry = { runs: 0, hit: new Set() };
        batterFormRef.current.set(batter, entry);
      }
      const outName = ball.outBatter ?? ball.out_batter;
      if (ball.wicket && outName === batter) {
        if (entry.runs >= 50) {
          pushMilestone(`${batter} falls for ${entry.runs}!`);
        }
        batterFormRef.current.delete(batter);
      } else {
        const before = entry.runs;
        entry.runs += bat;
        for (const t of MILESTONE_RUNS) {
          if (before < t && entry.runs >= t && !entry.hit.has(t)) {
            entry.hit.add(t);
            if (t === 100) {
              return {
                kind: 'century',
                key: `m-${ball.seq}-${Date.now()}`,
                title: 'CENTURY!',
                sub: `${batter} reaches three figures`,
              };
            }
            pushMilestone(`${MILESTONE_LABEL[t]} for ${batter}!`);
          }
        }
      }
    }

    return null;
  }

  async function reactToBall(seq, emoji) {
    try {
      await fetch(`${API}/api/matches/${selectedMatchId}/reactions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ seq, emoji }),
      });
    } catch {
      // Reactions are best-effort — the WS event updates everyone anyway.
    }
  }

  const currentInnings = balls.length
    ? balls[balls.length - 1].innings
    : 1;

  const inningsBalls = balls.filter(
    (ball) => ball.innings === currentInnings
  );

  const batRuns = (ball) =>
    Number(ball.runs_bat ?? ball.runs ?? 0);

  const totalRuns = inningsBalls.reduce(
    (sum, ball) => sum + batRuns(ball) + Number(ball.extras ?? 0),
    0
  );

  const totalWickets = inningsBalls.filter(
    (ball) => ball.wicket
  ).length;

  const legalBalls = inningsBalls.filter(
    (ball) => ball.is_legal ?? ball.legal
  ).length;

  const overs = `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;

  const allInningsScores = [...new Set(balls.map((b) => b.innings))]
    .sort((a, b) => a - b)
    .map((inn) => {
      const ib = balls.filter((b) => b.innings === inn);
      const runs = ib.reduce(
        (s, b) => s + batRuns(b) + Number(b.extras ?? 0),
        0
      );
      const wkts = ib.filter((b) => b.wicket).length;
      const legal = ib.filter((b) => b.is_legal ?? b.legal).length;
      return {
        innings: inn,
        runs,
        wickets: wkts,
        overs: `${Math.floor(legal / 6)}.${legal % 6}`,
      };
    });

  const recentBalls = inningsBalls.slice(-12).reverse();

  const latestCommentary = feedPaused
    ? []
    : inningsBalls.slice(-8).reverse();

  const scoreboard = matchDetail?.scoreboard;
  const nextOver = matchDetail?.nextOver;
  const matchStatus = matchDetail?.match?.status || 'live';
  const matchName =
    matchDetail?.match?.name ||
    matches.find((match) => match.id === selectedMatchId)?.name ||
    'Loading match...';

  function selectMatch(matchId) {
    localStorage.setItem('kb_match', matchId);
    setSelectedMatchId(matchId);
    setBalls([]);
    setChatMessages([]);
    setLeaderboard([]);
    setAskAnswer('');
    setAskStatus('');
    setPredStatus('');
    setMatchDetail(null);
    setScorecard(null);
    setMatchEnd(null);
    setFeedPaused(false);
  }

  function openMatch(matchId) {
    selectMatch(matchId);
    setActiveTab('commentary');
    setView('match');
    localStorage.setItem('kb_view', 'match');
    setNavOpen(false);
  }

  function goHome(scrollToMatches = false) {
    setView('home');
    localStorage.setItem('kb_view', 'home');
    setNavOpen(false);
    if (scrollToMatches) {
      setTimeout(() => {
        document
          .getElementById('live-matches')
          ?.scrollIntoView({ behavior: 'smooth' });
      }, 60);
    } else {
      window.scrollTo({ top: 0 });
    }
  }

  function goMatchTab(tab) {
    setActiveTab(tab);
    setView('match');
    localStorage.setItem('kb_view', 'match');
    setNavOpen(false);
    window.scrollTo({ top: 0 });
  }

  function logout() {
    localStorage.removeItem('token');
    setUser(null);
    setAuthStatus('');
  }

  async function handleAuth() {
    setAuthStatus('Please wait...');

    const endpoint =
      authMode === 'login'
        ? 'login'
        : 'signup';

    const body =
      authMode === 'login'
        ? {
            email: authEmail,
            password: authPassword,
          }
        : {
            name: authName,
            email: authEmail,
            password: authPassword,
          };

    try {
      const response = await fetch(
        `${API}/api/auth/${endpoint}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        }
      );

      const data = await response.json();

      if (!response.ok) {
        setAuthStatus(data.error || 'Authentication failed');
        return;
      }

      localStorage.setItem('token', data.token);
      setUser(data.user);
      setAuthStatus('');
      setAuthPassword('');
      setAuthOpen(false);
    } catch (error) {
      setAuthStatus('Cannot connect to the server');
    }
  }

  async function startMatch() {
    try {
      const response = await fetch(
        `${API}/api/matches/${selectedMatchId}/simulate`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...authHeaders(),
          },
          body: JSON.stringify({ action: 'start' }),
        }
      );

      const data = await response.json();

      if (response.ok) {
        alert('Match started successfully!');
      } else {
        alert(data.error || 'Failed to start match');
      }
    } catch (error) {
      alert('Could not connect to the server');
    }
  }

  async function sendChatMessage() {
    if (!chatText.trim()) return;

    setChatStatus('Sending...');

    try {
      const response = await fetch(
        `${API}/api/matches/${selectedMatchId}/chat`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...authHeaders(),
          },
          body: JSON.stringify({
            text: chatText,
          }),
        }
      );

      const data = await response.json();

      if (!response.ok) {
        setChatStatus(data.error || 'Message failed');
        return;
      }

      setChatMessages((previous) => {
        const exists = previous.some(
          (item) => item.id === data.id
        );

        return exists ? previous : [...previous, data];
      });

      setChatText('');
      setChatStatus('');
    } catch (error) {
      setChatStatus('Could not send message');
    }
  }

  async function submitPrediction(bucket) {
    if (!user) {
      setPredStatus('Please log in to predict.');
      return;
    }

    if (!nextOver) {
      setPredStatus('No open over to predict right now.');
      return;
    }

    setPredStatus('Submitting...');

    try {
      const response = await fetch(
        `${API}/api/matches/${selectedMatchId}/predictions`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...authHeaders(),
          },
          body: JSON.stringify({
            innings: nextOver.innings,
            over: nextOver.over,
            bucket,
          }),
        }
      );

      const data = await response.json();

      if (!response.ok) {
        setPredStatus(data.error || 'Prediction failed');
        return;
      }

      setPredStatus(`Locked in: ${bucket} runs for over ${nextOver.over}!`);

      const boardResponse = await fetch(
        `${API}/api/matches/${selectedMatchId}/leaderboard`
      );

      if (boardResponse.ok) {
        const boardData = await boardResponse.json();
        setLeaderboard(boardData.leaderboard);
      }
    } catch (error) {
      setPredStatus('Could not submit prediction');
    }
  }

  async function askMatchAI() {
    if (!askQuestion.trim()) return;

    if (!user) {
      setAskStatus('Please log in to ask the AI.');
      return;
    }

    setAskStatus('Thinking...');
    setAskAnswer('');

    try {
      const response = await fetch(
        `${API}/api/matches/${selectedMatchId}/ask`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...authHeaders(),
          },
          body: JSON.stringify({
            question: askQuestion,
          }),
        }
      );

      const data = await response.json();

      if (!response.ok) {
        setAskStatus(data.error || 'AI request failed');
        return;
      }

      setAskAnswer(data.answer);
      setAskStatus('');
    } catch (error) {
      setAskStatus('Could not reach the AI service');
    }
  }

  function ballLabel(ball) {
    const extraType = ball.extra_type ?? ball.extraType;
    if (extraType === 'wide') return 'Wd';
    if (extraType === 'no-ball') return 'Nb';
    if (ball.wicket) return 'W';
    return batRuns(ball);
  }

  function ballClass(ball) {
    if (ball.wicket) return 'wicket';
    if (batRuns(ball) === 4) return 'four';
    if (batRuns(ball) === 6) return 'six';
    if (ball.extra_type ?? ball.extraType) return 'extra';
    return 'normal';
  }

  // ---------- player profiles & wagon wheel ----------

  async function openPlayer(name) {
    setPlayerModal({ name, data: null, error: null });
    try {
      const response = await fetch(
        `${API}/api/players/${encodeURIComponent(name)}/stats`
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Failed');
      setPlayerModal({ name, data, error: null });
    } catch {
      setPlayerModal({ name, data: null, error: 'Could not load stats' });
    }
  }

  async function openWagonWheel(name) {
    setWagon({ batter: name, balls: null });
    try {
      const response = await fetch(
        `${API}/api/matches/${selectedMatchId}/balls?tail=500`
      );
      const data = await response.json();
      const faced = (data.balls || []).filter(
        (b) => b.batter === name || b.batsman === name
      );
      setWagon({ batter: name, balls: faced });
    } catch {
      setWagon({ batter: name, balls: [] });
    }
  }

  // ---------- follow team & push alerts ----------

  const allTeams = [
    ...new Set(
      matches.flatMap((m) => [m.team1, m.team2]).filter(Boolean)
    ),
  ];
  const favoriteTeam = user?.favoriteTeam || user?.favorite_team || null;

  async function followTeam(team) {
    const value = team || null;
    try {
      const response = await fetch(`${API}/api/auth/favorite`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ team: value }),
      });
      const data = await response.json();
      if (response.ok && data.user) setUser(data.user);
    } catch {
      // ignore
    }
  }

  function urlBase64ToUint8Array(base64) {
    const padding = '='.repeat((4 - (base64.length % 4)) % 4);
    const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }

  async function toggleAlerts() {
    if (!user) return;
    setPushBusy(true);
    try {
      if (alertsOn) {
        const reg = await navigator.serviceWorker?.getRegistration();
        const sub = await reg?.pushManager?.getSubscription();
        await sub?.unsubscribe();
        localStorage.removeItem('kb_push');
        setAlertsOn(false);
        return;
      }

      if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
        return;
      }

      const permission = await Notification.requestPermission();
      if (permission !== 'granted') return;

      const configResponse = await fetch(`${API}/api/push/config`);
      const config = await configResponse.json();
      if (!config.enabled || !config.publicKey) return;

      const reg = await navigator.serviceWorker.register('/sw.js');
      const subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(config.publicKey),
      });

      const response = await fetch(`${API}/api/push/subscribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ subscription: subscription.toJSON() }),
      });

      if (response.ok) {
        localStorage.setItem('kb_push', '1');
        setAlertsOn(true);
      }
    } catch (error) {
      console.error('Push setup failed:', error);
    } finally {
      setPushBusy(false);
    }
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">KB</span>
          <span className="brand-name">
            Krikbuzz<span className="brand-tag">Live</span>
          </span>
        </div>

        <nav className={`main-nav ${navOpen ? 'open' : ''}`} aria-label="Primary">
          <button
            className={`nav-link ${view === 'home' ? 'active' : ''}`}
            onClick={() => goHome()}
          >
            <Home size={15} /> Home
          </button>
          <button className="nav-link" onClick={() => goHome(true)}>
            <Radio size={15} /> Live Matches
          </button>
          <button
            className={`nav-link ${view === 'match' && activeTab === 'predictions' ? 'active' : ''}`}
            onClick={() => goMatchTab('predictions')}
          >
            <Target size={15} /> Predictions
          </button>
          <button
            className={`nav-link ${view === 'match' && activeTab === 'leaderboard' ? 'active' : ''}`}
            onClick={() => goMatchTab('leaderboard')}
          >
            <Trophy size={15} /> Leaderboard
          </button>
          <button
            className={`nav-link ${view === 'match' && activeTab === 'ai' ? 'active' : ''}`}
            onClick={() => goMatchTab('ai')}
          >
            <Bot size={15} /> Ask AI
          </button>
        </nav>

        <div className="topbar-right">
          {user ? (
            <div className="user-chip">
              <span className="user-avatar">
                {user.name?.[0]?.toUpperCase() || 'F'}
              </span>
              <span className="user-name">{user.name}</span>
              {allTeams.length > 0 && (
                <select
                  className="follow-select"
                  value={favoriteTeam || ''}
                  onChange={(e) => followTeam(e.target.value || null)}
                  aria-label="Follow a team"
                  title="Follow a team for targeted alerts"
                >
                  <option value="">No team</option>
                  {allTeams.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              )}
              <button
                className={`ghost-btn ${alertsOn ? 'alerts-on' : ''}`}
                onClick={toggleAlerts}
                disabled={pushBusy}
                title="Wicket & match alerts"
              >
                {alertsOn ? 'Alerts on' : 'Alerts'}
              </button>
              <button className="ghost-btn" onClick={logout}>
                Log out
              </button>
            </div>
          ) : (
            <div className="auth-menu">
              <button
                className="ghost-btn"
                onClick={() => setAuthOpen((open) => !open)}
                aria-expanded={authOpen}
                aria-haspopup="dialog"
              >
                Sign in
              </button>
              {authOpen && (
                <>
                  <div
                    className="auth-backdrop"
                    onClick={() => setAuthOpen(false)}
                  />
                  <div
                    className="auth-dropdown"
                    role="dialog"
                    aria-label="Sign in or create account"
                  >
                    <div className="auth-dropdown-head">
                      <h2>
                        {authMode === 'login'
                          ? 'Welcome back'
                          : 'Join the crowd'}
                      </h2>
                      <button
                        className="ghost-btn small"
                        onClick={() => setAuthOpen(false)}
                        aria-label="Close sign in"
                      >
                        ✕
                      </button>
                    </div>

                    {authMode === 'signup' && (
                      <input
                        type="text"
                        placeholder="Your name"
                        value={authName}
                        onChange={(event) => setAuthName(event.target.value)}
                      />
                    )}

                    <input
                      type="email"
                      placeholder="Email address"
                      value={authEmail}
                      onChange={(event) => setAuthEmail(event.target.value)}
                      autoFocus
                    />

                    <input
                      type="password"
                      placeholder="Password (min. 8 characters)"
                      value={authPassword}
                      onChange={(event) => setAuthPassword(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') handleAuth();
                      }}
                    />

                    <button className="primary-btn block" onClick={handleAuth}>
                      {authMode === 'login' ? 'Log in' : 'Create account'}
                    </button>

                    <p className="auth-switch">
                      {authMode === 'login'
                        ? 'New here? '
                        : 'Already have an account? '}
                      <button
                        className="link-btn"
                        onClick={() => {
                          setAuthMode(
                            authMode === 'login' ? 'signup' : 'login'
                          );
                          setAuthStatus('');
                        }}
                      >
                        {authMode === 'login' ? 'Sign up' : 'Log in'}
                      </button>
                    </p>

                    {authStatus && (
                      <p className="form-status">{authStatus}</p>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          <div className={`conn-pill ${connection === 'Live' ? 'is-live' : ''}`}>
            <span className="conn-dot"></span>
            {connection}
          </div>
          <button
            className="nav-toggle"
            onClick={() => setNavOpen((open) => !open)}
            aria-label="Toggle navigation"
            aria-expanded={navOpen}
          >
            {navOpen ? <X size={18} /> : <Menu size={18} />}
          </button>
        </div>
      </header>

      <main className="page">
        {view === 'home' ? (
          <>
            <section className="hero">
              <div className="hero-glow" aria-hidden="true" />
              <div className="hero-ball" aria-hidden="true">
                <span />
              </div>
              <div className="hero-content">
                <span className="hero-kicker">
                  <Radio size={13} /> Live cricket · ball by ball
                </span>
                <h1 className="hero-title">
                  Every Ball.
                  <br />
                  Every Moment.
                  <br />
                  <span className="hero-live">Live.</span>
                </h1>
                <p className="hero-sub">
                  Experience cricket like never before.
                </p>
                <div className="hero-actions">
                  <button
                    className="primary-btn hero-cta"
                    onClick={() => goHome(true)}
                  >
                    Explore Live Matches
                  </button>
                  <span className="hero-count">
                    {matches.length} match
                    {matches.length === 1 ? '' : 'es'} live now
                  </span>
                </div>
              </div>
            </section>

            <section className="live-matches" id="live-matches">
              <div className="section-head">
                <h2>Live Matches</h2>
                <span className="section-sub">
                  Scores update in real time
                </span>
              </div>

              {matches.length === 0 ? (
                <div className="card empty-state">
                  <p className="empty">
                    No live matches right now — new fixtures start
                    automatically. Check back in a moment.
                  </p>
                </div>
              ) : (
                <div className="match-grid">
                  {matches.map((match) => (
                    <MatchCard
                      key={match.id}
                      match={match}
                      detail={homeScores[match.id]}
                      isFavorite={
                        !!favoriteTeam &&
                        (match.team1 === favoriteTeam ||
                          match.team2 === favoriteTeam)
                      }
                      onOpen={() => openMatch(match.id)}
                    />
                  ))}
                </div>
              )}
            </section>

            <footer className="site-footer">
              <span>Krikbuzz Live</span>
              <span>
                Ball-by-ball cricket · predictions · AI commentary
              </span>
            </footer>
          </>
        ) : (
          <>
            <div className="match-toolbar">
              <button className="ghost-btn" onClick={() => goHome()}>
                <ArrowLeft size={14} /> All matches
              </button>
              <span className="match-toolbar-name">{matchName}</span>
            </div>

        {matchEnd && matchEnd.matchId === selectedMatchId && (
          <div className="match-end-banner">
            <strong>Full time</strong> — {matchEnd.summary}
          </div>
        )}

        {matchReport?.matchId === selectedMatchId && (
          <section className="card report-card">
            <div className="card-head">
              <h2>Match report</h2>
              {matchReport.mom && (
                <span className="card-sub mom-badge">
                  Player of the match: {matchReport.mom}
                </span>
              )}
            </div>
            <div className="report-body">
              {matchReport.report
                .split(/\n+/)
                .filter(Boolean)
                .map((para, i) => (
                  <p key={i}>{para}</p>
                ))}
            </div>
          </section>
        )}

        <section className="scoreboard">
          <div className="sb-top">
            <div className="sb-live">
              <span className="sb-dot"></span>
              {matchStatus === 'live' ? 'LIVE' : matchStatus.toUpperCase()}
            </div>
            <h1 className="sb-title">
              {matchDetail?.match?.team1 && matchDetail?.match?.team2 ? (
                <>
                  {matchDetail.match.team1}{' '}
                  <TeamFlag name={matchDetail.match.team1} /> vs{' '}
                  {matchDetail.match.team2}{' '}
                  <TeamFlag name={matchDetail.match.team2} />
                </>
              ) : (
                matchName
              )}
            </h1>
            {user?.role === 'admin' && matchStatus === 'live' && (
              <button className="ghost-btn" onClick={startMatch}>
                Restart sim
              </button>
            )}
          </div>

          {scoreboard?.innings?.length > 0 ? (
            <div className="sb-innings">
              {scoreboard.innings.map((inn) => (
                <div
                  key={inn.innings}
                  className={`sb-inn ${inn.innings === scoreboard.currentInnings ? 'current' : ''}`}
                >
                  <div className="sb-inn-team">
                    <TeamFlag name={inn.battingTeam} />
                    {inn.battingTeam}
                  </div>
                  <div className="sb-inn-score">
                    {inn.runs}
                    <span className="sb-wkts">/{inn.wickets}</span>
                  </div>
                  <div className="sb-inn-meta">
                    {inn.complete ? 'Done' : `${inn.oversText} ov`} · RR {inn.runRate}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="sb-innings">
              <div className={`sb-inn current`}>
                <div className="sb-inn-team">
                  <TeamFlag
                    name={
                      scoreboard?.current?.battingTeam ||
                      matchName.split(' vs ')[0]
                    }
                  />
                  {scoreboard?.current?.battingTeam || matchName.split(' vs ')[0]}
                </div>
                <div className="sb-inn-score">
                  {totalRuns}
                  <span className="sb-wkts">/{totalWickets}</span>
                </div>
                <div className="sb-inn-meta">
                  Inn {currentInnings} · {overs} ov
                </div>
              </div>
            </div>
          )}

          {allInningsScores.length === 0 && legalBalls > 0 && (
            <p className="sb-note">Ball-by-ball data loading…</p>
          )}
        </section>

        <nav className="match-tabs" aria-label="Match sections">
          {MATCH_TABS.map((tab) => (
            <button
              key={tab.id}
              className={`match-tab ${activeTab === tab.id ? 'active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </nav>

        {activeTab === 'commentary' && (
          <section className="card tab-panel-card">
            <div className="card-head">
              <h2>Ball by ball</h2>
                <button
                  className="ghost-btn small"
                  onClick={() => setFeedPaused((p) => !p)}
                >
                  {feedPaused ? 'Resume' : 'Pause'}
                </button>
              </div>

              <div className="ball-dots" aria-hidden="true">
                {recentBalls.length === 0 ? (
                  <p className="empty">Waiting for the first ball…</p>
                ) : (
                  recentBalls.map((ball) => (
                    <span
                      className={`dot ${ballClass(ball)}`}
                      key={ball.seq}
                      title={`Over ${ball.over} ball ${ball.ball_in_over ?? ball.ball}`}
                    >
                      {ballLabel(ball)}
                    </span>
                  ))
                )}
              </div>

              <div className="feed">
                {latestCommentary.length === 0 ? (
                  <p className="empty">
                    {feedPaused ? 'Feed paused.' : 'Commentary will appear here.'}
                  </p>
                ) : (
                  latestCommentary.map((ball) => (
                    <div className="feed-item" key={ball.seq}>
                      <span className={`feed-badge ${ballClass(ball)}`}>
                        {ballLabel(ball)}
                      </span>
                      <div className="feed-body">
                        <div className="feed-meta">
                          Over {ball.over} · Ball {ball.ball_in_over ?? ball.ball}
                          {' · '}
                          {ball.batsman} vs {ball.bowler}
                        </div>
                        <p>{ball.commentary}</p>
                        <div className="feed-reactions">
                          {REACTION_EMOJIS.map((emoji) => {
                            const count =
                              reactions[ball.seq]?.[emoji] || 0;
                            return (
                              <button
                                key={emoji}
                                type="button"
                                className="react-btn"
                                onClick={() =>
                                  reactToBall(ball.seq, emoji)
                                }
                                aria-label={`React ${emoji}`}
                              >
                                {emoji}
                                {count > 0 && (
                                  <span
                                    key={count}
                                    className="react-count"
                                  >
                                    {count}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      {floaters
                        .filter((f) => f.seq === ball.seq)
                        .map((f) => (
                          <span key={f.id} className="react-float">
                            {f.emoji}
                          </span>
                        ))}
                    </div>
                  ))
                )}
              </div>
          </section>
        )}

        {activeTab === 'scorecard' && (
          <>
            {scorecard ? (
              <section className="card tab-panel-card">
                <div className="card-head">
                  <h2>Scorecard</h2>
                  <span className="card-sub">
                    Inn {scorecard.innings} · {scorecard.battingTeam}
                  </span>
                </div>

                <table className="stat-table">
                  <thead>
                    <tr>
                      <th>Batter</th>
                      <th>R</th>
                      <th>B</th>
                      <th>SR</th>
                    </tr>
                  </thead>
                  <tbody>
                    {scorecard.batsmen.slice(0, 6).map((b) => (
                      <tr key={b.name}>
                        <td>
                          <button
                            className="player-link"
                            onClick={() => openPlayer(b.name)}
                            title="View career stats"
                          >
                            {b.name}
                          </button>
                          {b.notOut ? '*' : ''}
                        </td>
                        <td>{b.runs}</td>
                        <td>{b.balls}</td>
                        <td>{b.strikeRate}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <table className="stat-table">
                  <thead>
                    <tr>
                      <th>Bowler</th>
                      <th>W</th>
                      <th>R</th>
                      <th>Eco</th>
                    </tr>
                  </thead>
                  <tbody>
                    {scorecard.bowlers.slice(0, 6).map((b) => (
                      <tr key={b.name}>
                        <td>
                          <button
                            className="player-link"
                            onClick={() => openPlayer(b.name)}
                            title="View career stats"
                          >
                            {b.name}
                          </button>
                        </td>
                        <td>{b.wickets}</td>
                        <td>{b.runsConceded}</td>
                        <td>{b.economy}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            ) : (
              <section className="card tab-panel-card">
                <p className="empty">
                  Scorecard will appear once the match gets going.
                </p>
              </section>
            )}
          </>
        )}

        {activeTab === 'predictions' && (
          <section className="card tab-panel-card">
            <div className="card-head">
              <h2>Predict next over</h2>
                <span className="card-sub">
                  {nextOver
                    ? `Inn ${nextOver.innings} · Over ${nextOver.over}`
                    : 'Match finished'}
                </span>
              </div>

              <div className="bucket-row">
                {BUCKETS.map((bucket) => (
                  <button
                    key={bucket}
                    className={`bucket-btn ${predBucket === bucket ? 'selected' : ''}`}
                    onClick={() => setPredBucket(bucket)}
                    disabled={!user || !nextOver}
                  >
                    {bucket}
                    <span>runs</span>
                  </button>
                ))}
              </div>

              <button
                className="primary-btn block"
                onClick={() => submitPrediction(predBucket)}
                disabled={!user || !nextOver}
              >
                Lock prediction
              </button>

              {predStatus && <p className="form-status">{predStatus}</p>}

          </section>
        )}

        {activeTab === 'leaderboard' && (
          <section className="card tab-panel-card">
            <div className="card-head">
              <h2>Leaderboard</h2>
              <span className="card-sub">Match predictions</span>
            </div>
            {leaderboard.length === 0 ? (
              <p className="empty">
                No predictions yet — be the first on the board.
              </p>
            ) : (
              <ol className="lb-list">
                {leaderboard.slice(0, 10).map((entry, index) => (
                  <li
                    key={entry.user_id || entry.name}
                    className={index < 3 ? 'lb-top' : ''}
                  >
                    <span className="lb-rank">{index + 1}</span>
                    <span className="lb-name">{entry.name}</span>
                    <span className="lb-score">
                      {entry.points} pts
                      <em>
                        {entry.correct}✓ {entry.close}≈
                      </em>
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </section>
        )}

        {activeTab === 'chat' && (
          <section className="card tab-panel-card">
            <div className="card-head">
              <h2>Fan chat</h2>
              <span className="card-sub">Live discussion</span>
            </div>

            <div className="chat-messages">
              {chatMessages.length === 0 ? (
                <p className="empty">No messages yet. Start the conversation!</p>
              ) : (
                chatMessages.slice(-30).map((message) => (
                  <div className="chat-message" key={message.id}>
                    <span className="chat-avatar" aria-hidden="true">
                      {(message.user_name || message.name || 'Fan')
                        .charAt(0)
                        .toUpperCase()}
                    </span>
                    <div className="chat-body">
                      <div className="chat-meta">
                        <strong>{message.user_name || message.name || 'Fan'}</strong>
                        <time>{new Date(message.created_at || message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
                      </div>
                      <p>{message.text}</p>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="chat-input-area">
              <input
                type="text"
                placeholder={user ? 'Type your message…' : 'Log in to chat'}
                value={chatText}
                onChange={(event) => setChatText(event.target.value)}
                maxLength={500}
                disabled={!user}
              />
              <button className="primary-btn" onClick={sendChatMessage} disabled={!user}>
                Send
              </button>
            </div>

            {chatStatus && <p className="form-status">{chatStatus}</p>}
          </section>
        )}

        {activeTab === 'ai' && (
          <section className="card tab-panel-card">
            <div className="card-head">
              <h2>Ask the match</h2>
              <span className="card-sub">AI · grounded in live data</span>
            </div>

            <div className="ai-chips">
              {AI_SUGGESTIONS.map((question) => (
                <button
                  key={question}
                  type="button"
                  className="ai-chip"
                  onClick={() => setAskQuestion(question)}
                  disabled={!user}
                >
                  {question}
                </button>
              ))}
            </div>

            <div className="chat-input-area">
              <input
                type="text"
                placeholder="e.g. Who is the top scorer?"
                value={askQuestion}
                onChange={(event) => setAskQuestion(event.target.value)}
                maxLength={500}
                disabled={!user}
              />
              <button className="primary-btn" onClick={askMatchAI} disabled={!user}>
                Ask
              </button>
            </div>

            {askStatus && <p className="form-status">{askStatus}</p>}

            {askAnswer && (
              <div className="ai-answer">
                <strong>Krikbuzz AI</strong>
                <p>{askAnswer}</p>
              </div>
            )}
          </section>
        )}

        <footer className="site-footer">
          <span>Krikbuzz Live</span>
          <span>Ball-by-ball cricket · predictions · AI commentary</span>
        </footer>
          </>
        )}
      </main>

      {playerModal && (
        <div
          className="modal-backdrop"
          onClick={() => setPlayerModal(null)}
          role="presentation"
        >
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-label={`Stats for ${playerModal.name}`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="card-head">
              <h2>{playerModal.name}</h2>
              <button
                className="ghost-btn small"
                onClick={() => setPlayerModal(null)}
              >
                Close
              </button>
            </div>

            {!playerModal.data && !playerModal.error && (
              <p className="empty">Loading career stats…</p>
            )}
            {playerModal.error && (
              <p className="empty">{playerModal.error}</p>
            )}

            {playerModal.data && (
              <>
                <p className="modal-sub">
                  {playerModal.data.team || 'Free agent'}
                  {playerModal.data.opponent
                    ? ` vs ${playerModal.data.opponent}`
                    : ''}
                  {' · '}
                  {playerModal.data.matches} matches
                </p>

                <h3 className="modal-h">Batting</h3>
                <table className="stat-table">
                  <tbody>
                    <tr>
                      <td>Runs</td>
                      <td>{playerModal.data.batting.runs}</td>
                    </tr>
                    <tr>
                      <td>Balls</td>
                      <td>{playerModal.data.batting.balls}</td>
                    </tr>
                    <tr>
                      <td>Strike rate</td>
                      <td>{playerModal.data.batting.strikeRate}</td>
                    </tr>
                    <tr>
                      <td>4s / 6s</td>
                      <td>
                        {playerModal.data.batting.fours} /{' '}
                        {playerModal.data.batting.sixes}
                      </td>
                    </tr>
                  </tbody>
                </table>

                <h3 className="modal-h">Bowling</h3>
                <table className="stat-table">
                  <tbody>
                    <tr>
                      <td>Wickets</td>
                      <td>{playerModal.data.bowling.wickets}</td>
                    </tr>
                    <tr>
                      <td>Runs conceded</td>
                      <td>{playerModal.data.bowling.runsConceded}</td>
                    </tr>
                    <tr>
                      <td>Overs</td>
                      <td>{playerModal.data.bowling.overs}</td>
                    </tr>
                    <tr>
                      <td>Economy</td>
                      <td>{playerModal.data.bowling.economy}</td>
                    </tr>
                  </tbody>
                </table>

                {Object.keys(playerModal.data.batting.dismissals).length >
                  0 && (
                  <p className="modal-sub">
                    Dismissals:{' '}
                    {Object.entries(playerModal.data.batting.dismissals)
                      .map(([type, count]) => `${type.replace('_', ' ')} ×${count}`)
                      .join(', ')}
                  </p>
                )}

                <button
                  className="ghost-btn"
                  onClick={() => openWagonWheel(playerModal.name)}
                >
                  Wagon wheel — this match
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {wagon && (
        <div
          className="modal-backdrop"
          onClick={() => setWagon(null)}
          role="presentation"
        >
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-label={`Wagon wheel for ${wagon.batter}`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="card-head">
              <h2>Wagon wheel</h2>
              <button
                className="ghost-btn small"
                onClick={() => setWagon(null)}
              >
                Close
              </button>
            </div>
            <p className="modal-sub">{wagon.batter} · this match</p>

            {wagon.balls === null && (
              <p className="empty">Loading ball positions…</p>
            )}
            {wagon.balls !== null && wagon.balls.length === 0 && (
              <p className="empty">No balls faced yet.</p>
            )}
            {wagon.balls !== null && wagon.balls.length > 0 && (
              <>
                <WagonWheel balls={wagon.balls} />
                <div className="ww-legend">
                  <span><i style={{ background: '#7d8aa3' }} /> dot</span>
                  <span><i style={{ background: '#d8dee9' }} /> 1-3</span>
                  <span><i style={{ background: '#67e8f9' }} /> 4</span>
                  <span><i style={{ background: 'var(--accent)' }} /> 6</span>
                  <span><i style={{ background: 'var(--red)' }} /> wicket</span>
                  <span><i style={{ background: 'var(--amber)' }} /> extra</span>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {view === 'match' && milestones.length > 0 && (
        <div className="milestone-stack" aria-live="polite">
          {milestones.map((m) => (
            <div key={m.id} className="milestone-toast">
              {m.text}
            </div>
          ))}
        </div>
      )}

      {celebration && view === 'match' && (
        <Celebration
          celebration={celebration}
          onDone={() => setCelebration(null)}
        />
      )}
    </div>
  );
}

const KIND_COLORS = {
  four: ['#67e8f9', '#a3e635', '#ffffff', '#7dd3fc'],
  six: ['#ffd166', '#a3e635', '#e879f9', '#ffffff'],
  wicket: ['#ff4d6d', '#ffd166', '#ffffff', '#7d8aa3'],
  century: ['#ffd166', '#a3e635', '#e879f9', '#ffffff'],
  'hat-trick': ['#a3e635', '#ffd166', '#ff4d6d', '#ffffff'],
};

const BIG_KINDS = new Set(['six', 'century', 'hat-trick']);

// Full-screen moment for boundaries, wickets, centuries and hat-tricks:
// flash, confetti burst, big typography, and (post-gesture) a stinger.
function Celebration({ celebration, onDone }) {
  useEffect(() => {
    const timer = setTimeout(onDone, 2600);
    return () => clearTimeout(timer);
  }, [onDone]);

  const palette = KIND_COLORS[celebration.kind] || CONFETTI_COLORS;
  const count = BIG_KINDS.has(celebration.kind) ? 36 : 24;

  const particles = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => {
        const angle =
          (i / 24) * Math.PI * 2 + Math.random() * 0.6;
        const dist = 120 + Math.random() * 220;
        return {
          dx: Math.cos(angle) * dist,
          dy: Math.sin(angle) * dist - 80,
          rot: Math.random() * 720 - 360,
          delay: Math.random() * 0.15,
          color: palette[i % palette.length],
          size: 6 + Math.random() * 8,
          round: Math.random() > 0.5,
        };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [celebration.kind]
  );

  return (
    <div
      className={`celebration celebration-${celebration.kind}`}
      key={celebration.key}
      aria-hidden="true"
    >
      <div className="celebration-flash" />
      <div className="celebration-burst">
        {particles.map((p, i) => (
          <span
            key={i}
            className="confetti"
            style={{
              '--dx': `${p.dx}px`,
              '--dy': `${p.dy}px`,
              '--rot': `${p.rot}deg`,
              '--delay': `${p.delay}s`,
              '--color': p.color,
              width: p.size,
              height: p.round ? p.size : p.size * 0.5,
              borderRadius: p.round ? '50%' : '2px',
            }}
          />
        ))}
      </div>
      <div className="celebration-text">
        <strong>{celebration.title}</strong>
        <span>{celebration.sub}</span>
      </div>
    </div>
  );
}

// Pitch-position wagon wheel. Ball placement is derived deterministically
// from the ball seq so every fan sees the same wheel for the same ball.
function WagonWheel({ balls }) {
  const faced = balls.filter(
    (b) => (b.extra_type ?? b.extraType) !== 'wide'
  );

  const dots = faced.map((b) => {
    const seed = (Number(b.seq) * 2654435761) >>> 0;
    let angle = ((seed % 628) / 100) * Math.PI;
    if (seed % 2 === 0) angle += Math.PI; // mirror to the other side

    const runs = Number(b.runs_bat ?? b.runs) || 0;
    let dist;
    let cls = 'dot';
    if (b.wicket) {
      dist = 26;
      cls = 'wicket';
    } else if (runs >= 6) {
      dist = 90;
      cls = 'six';
    } else if (runs === 4) {
      dist = 84;
      cls = 'four';
    } else if (runs >= 1) {
      dist = 60;
      cls = 'runs';
    } else if (b.extra_type ?? b.extraType) {
      dist = 55;
      cls = 'extra';
    } else {
      dist = 48;
    }

    return {
      key: b.seq,
      x: 110 + Math.cos(angle) * dist,
      y: 110 + Math.sin(angle) * dist * 0.92,
      cls,
    };
  });

  return (
    <svg viewBox="0 0 220 220" className="wagon-svg" role="img"
      aria-label="Wagon wheel of ball positions">
      <circle cx="110" cy="110" r="98" className="ww-boundary" />
      <circle cx="110" cy="110" r="98" className="ww-inner" />
      {/* pitch, bowler's end at top */}
      <rect x="102" y="14" width="16" height="192" className="ww-pitch" />
      <rect x="104" y="14" width="4" height="8" className="ww-stumps" />
      <rect x="112" y="14" width="4" height="8" className="ww-stumps" />
      <rect x="104" y="198" width="4" height="8" className="ww-stumps" />
      <rect x="112" y="198" width="4" height="8" className="ww-stumps" />
      {dots.map((d) => (
        <circle key={d.key} cx={d.x.toFixed(1)} cy={d.y.toFixed(1)}
          r="4.5" className={`ww-dot ${d.cls}`} />
      ))}
    </svg>
  );
}

export default App;
