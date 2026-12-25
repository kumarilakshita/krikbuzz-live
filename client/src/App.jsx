import { useEffect, useRef, useState } from 'react';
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

  // Scoreboard detail + scorecard, refreshed on an interval.
  async function loadMatchDetail() {
    if (!selectedMatchId) return;

    try {
      const [detailResponse, cardResponse] = await Promise.all([
        fetch(`${API}/api/matches/${selectedMatchId}`),
        fetch(`${API}/api/matches/${selectedMatchId}/scorecard`),
      ]);

      if (detailResponse.ok) {
        setMatchDetail(await detailResponse.json());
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
        const [chatResponse, boardResponse] = await Promise.all([
          fetch(`${API}/api/matches/${selectedMatchId}/chat`),
          fetch(`${API}/api/matches/${selectedMatchId}/leaderboard`),
        ]);

        if (chatResponse.ok) {
          const data = await chatResponse.json();
          setChatMessages(data.messages);
        }

        if (boardResponse.ok) {
          const data = await boardResponse.json();
          setLeaderboard(data.leaderboard);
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

  useEffect(() => {
    lastSeqRef.current = 0;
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

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">KB</span>
          <span className="brand-name">
            Krikbuzz<span className="brand-tag">Live</span>
          </span>
        </div>

        <div className="topbar-right">
          {user ? (
            <div className="user-chip">
              <span className="user-avatar">
                {user.name?.[0]?.toUpperCase() || 'F'}
              </span>
              <span className="user-name">{user.name}</span>
              <button className="ghost-btn" onClick={logout}>
                Log out
              </button>
            </div>
          ) : (
            <button
              className="ghost-btn"
              onClick={() => document.getElementById('auth-card')?.scrollIntoView({ behavior: 'smooth' })}
            >
              Sign in
            </button>
          )}

          <div className={`conn-pill ${connection === 'Live' ? 'is-live' : ''}`}>
            <span className="conn-dot"></span>
            {connection}
          </div>
        </div>
      </header>

      <main className="page">
        {!user && (
          <section className="card auth-card" id="auth-card">
            <div className="card-head">
              <h2>{authMode === 'login' ? 'Welcome back' : 'Join the crowd'}</h2>
              <span className="card-sub">Free fan account</span>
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
            />

            <input
              type="password"
              placeholder="Password (min. 8 characters)"
              value={authPassword}
              onChange={(event) => setAuthPassword(event.target.value)}
            />

            <button className="primary-btn" onClick={handleAuth}>
              {authMode === 'login' ? 'Log in' : 'Create account'}
            </button>

            <p className="auth-switch">
              {authMode === 'login'
                ? "New here? "
                : 'Already have an account? '}
              <button
                className="link-btn"
                onClick={() => {
                  setAuthMode(authMode === 'login' ? 'signup' : 'login');
                  setAuthStatus('');
                }}
              >
                {authMode === 'login' ? 'Sign up' : 'Log in'}
              </button>
            </p>

            {authStatus && <p className="form-status">{authStatus}</p>}
          </section>
        )}

        <nav className="match-rail" aria-label="Matches">
          {matches.map((match) => (
            <button
              key={match.id}
              className={`match-pill ${match.id === selectedMatchId ? 'active' : ''}`}
              onClick={() => selectMatch(match.id)}
            >
              <span className="pill-teams">{match.name}</span>
              <span className="pill-status">{match.status}</span>
            </button>
          ))}
        </nav>

        {matchEnd && matchEnd.matchId === selectedMatchId && (
          <div className="match-end-banner">
            <strong>Full time</strong> — {matchEnd.summary}
          </div>
        )}

        <section className="scoreboard">
          <div className="sb-top">
            <div className="sb-live">
              <span className="sb-dot"></span>
              {matchStatus === 'live' ? 'LIVE' : matchStatus.toUpperCase()}
            </div>
            <h1 className="sb-title">{matchName}</h1>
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
                  <div className="sb-inn-team">{inn.battingTeam}</div>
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

        <div className="grid">
          <div className="col-main">
            <section className="card">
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
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>

          <div className="col-side">
            {scorecard && (
              <section className="card">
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
                          {b.name}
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
                        <td>{b.name}</td>
                        <td>{b.wickets}</td>
                        <td>{b.runsConceded}</td>
                        <td>{b.economy}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            )}

            <section className="card">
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

              {leaderboard.length > 0 && (
                <div className="board">
                  <h3>Leaderboard</h3>
                  <ol>
                    {leaderboard.slice(0, 8).map((entry, index) => (
                      <li key={entry.user_id || entry.name}>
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
                </div>
              )}
            </section>
          </div>
        </div>

        <div className="grid bottom-grid">
          <section className="card">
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
                    <div className="chat-meta">
                      <strong>{message.user_name || message.name || 'Fan'}</strong>
                      <time>{new Date(message.created_at || message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
                    </div>
                    <p>{message.text}</p>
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

          <section className="card">
            <div className="card-head">
              <h2>Ask the match</h2>
              <span className="card-sub">AI · grounded in live data</span>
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
        </div>

        <footer className="site-footer">
          <span>Krikbuzz Live</span>
          <span>Ball-by-ball cricket · predictions · AI commentary</span>
        </footer>
      </main>
    </div>
  );
}

export default App;
