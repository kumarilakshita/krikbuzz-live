import { useEffect, useRef, useState } from 'react';
import './App.css';

const API = 'http://localhost:3000';
const WS_URL = 'ws://localhost:3000/ws';

function authHeaders() {
  const token = localStorage.getItem('token');
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function App() {
  const [balls, setBalls] = useState([]);
  const [matches, setMatches] = useState([]);
  const [selectedMatchId, setSelectedMatchId] = useState('demo');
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
  const [predInnings, setPredInnings] = useState(1);
  const [predOver, setPredOver] = useState(1);
  const [predBucket, setPredBucket] = useState('0-5');
  const [predStatus, setPredStatus] = useState('');
  const [askQuestion, setAskQuestion] = useState('');
  const [askAnswer, setAskAnswer] = useState('');
  const [askStatus, setAskStatus] = useState('');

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

    loadMatchData();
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
      }
    } catch (error) {
      console.error('Failed to load balls:', error);
    }
  }

  useEffect(() => {
    loadBalls();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedMatchId]);

  useEffect(() => {
    const ws = new WebSocket(`${WS_URL}?matchId=${selectedMatchId}&since=0`);

    ws.onopen = () => {
      setConnection('Live');
    };

    ws.onmessage = (event) => {
      const data = JSON.parse(event.data);

      // The server sends ball fields flat on the message.
      if (data.type === 'ball') {
        const ball = data.ball ?? data;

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
    };

    ws.onclose = () => setConnection('Disconnected');
    ws.onerror = () => setConnection('Connection error');

    return () => ws.close();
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

  const latestCommentary = inningsBalls.slice(-8).reverse();

  function selectMatch(matchId) {
    setSelectedMatchId(matchId);
    setBalls([]);
    setChatMessages([]);
    setLeaderboard([]);
    setAskAnswer('');
    setAskStatus('');
    setPredStatus('');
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

  async function submitPrediction() {
    if (!user) {
      setPredStatus('Please log in to predict.');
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
            innings: predInnings,
            over: predOver,
            bucket: predBucket,
          }),
        }
      );

      const data = await response.json();

      if (!response.ok) {
        setPredStatus(data.error || 'Prediction failed');
        return;
      }

      setPredStatus('Prediction locked in!');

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
      <header className="navbar">
        <div className="brand">
          <span className="brand-icon">🏏</span>
          <span>KrikBuzz<span className="brand-live"> LIVE</span></span>
        </div>

        <div className="nav-right">
          {user ? (
            <div className="nav-user">
              <span className="nav-user-name">{user.name}</span>
              <button className="nav-logout" onClick={logout}>
                Log out
              </button>
            </div>
          ) : null}

          <div className="nav-status">
            <span className={`status-dot ${connection === 'Live' ? 'active' : ''}`}></span>
            {connection}
          </div>
        </div>
      </header>

      <main className="dashboard">
        {!user && (
          <section className="panel auth-panel">
            <div className="section-heading">
              <h2>{authMode === 'login' ? 'Fan Login' : 'Create Fan Account'}</h2>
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

            <button onClick={handleAuth}>
              {authMode === 'login' ? 'Login' : 'Sign Up'}
            </button>

            <p>
              {authMode === 'login'
                ? "Don't have an account? "
                : 'Already have an account? '}

              <button
                onClick={() => {
                  setAuthMode(authMode === 'login' ? 'signup' : 'login');
                  setAuthStatus('');
                }}
              >
                {authMode === 'login' ? 'Sign Up' : 'Login'}
              </button>
            </p>

            {authStatus && <p className="chat-status">{authStatus}</p>}
          </section>
        )}

        <section className="panel">
          <div className="section-heading">
            <h2>Select Match</h2>
          </div>

          <select
            value={selectedMatchId}
            onChange={(event) => selectMatch(event.target.value)}
          >
            {matches.map((match) => (
              <option key={match.id} value={match.id}>
                {match.name} ({match.status})
              </option>
            ))}
          </select>
        </section>

        <section className="match-heading">
          <div className="live-label">
            <span className="live-pulse"></span>
            LIVE MATCH
          </div>

          <h1>{matches.find((match) => match.id === selectedMatchId)?.name || 'Loading match...'}</h1>
          <p>Live cricket updates · Ball by ball</p>
          {user?.role === 'admin' && (
            <button className="start-match-btn" onClick={startMatch}>
              Start Match
            </button>
          )}
        </section>

        <section className="score-card">
          <div className="innings-label">
            INNINGS {currentInnings}
          </div>

          <div className="score">
            {totalRuns}<span className="score-divider">/</span>{totalWickets}
          </div>

          <div className="overs">
            Overs <strong>{overs}</strong>
          </div>

          {allInningsScores
            .filter((inn) => inn.innings !== currentInnings)
            .map((inn) => (
              <div className="prev-innings" key={inn.innings}>
                Inn {inn.innings}: {inn.runs}/{inn.wickets} ({inn.overs} ov)
              </div>
            ))}

          <div className="score-details">
            <div>
              <span>RUNS</span>
              <strong>{totalRuns}</strong>
            </div>

            <div>
              <span>WICKETS</span>
              <strong>{totalWickets}</strong>
            </div>

            <div>
              <span>LEGAL BALLS</span>
              <strong>{legalBalls}</strong>
            </div>
          </div>
        </section>

        <section className="panel">
          <div className="section-heading">
            <h2>Recent Deliveries</h2>
            <span className="subheading">LATEST BALLS</span>
          </div>

          <div className="balls">
            {recentBalls.length === 0 ? (
              <p className="empty">Waiting for the first ball...</p>
            ) : (
              recentBalls.map((ball) => (
                <div
                  className={`ball ${ballClass(ball)}`}
                  key={ball.seq}
                  title={`Ball ${ball.seq}`}
                >
                  {ballLabel(ball)}
                </div>
              ))
            )}
          </div>

          <div className="ball-legend">
            <span><i className="legend-four"></i> 4 runs</span>
            <span><i className="legend-six"></i> 6 runs</span>
            <span><i className="legend-wicket"></i> Wicket</span>
          </div>
        </section>

        <section className="panel commentary-panel">
          <div className="section-heading">
            <h2>Live Commentary</h2>
            <span className="commentary-live">● LIVE</span>
          </div>

          {latestCommentary.length === 0 ? (
            <p className="empty">Commentary will appear here.</p>
          ) : (
            <div className="commentary-list">
              {latestCommentary.map((ball) => (
                <div className="commentary-item" key={ball.seq}>
                  <div className={`commentary-badge ${ballClass(ball)}`}>
                    {ballLabel(ball)}
                  </div>

                  <div className="commentary-text">
                    <div className="commentary-over">
                      {ball.innings}.{ball.over}.{ball.ball_in_over ?? ball.ball}
                    </div>
                    <p>{ball.commentary}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="panel prediction-panel">
          <div className="section-heading">
            <h2>Predict the Next Over</h2>
            <span className="subheading">EARN POINTS</span>
          </div>

          <div className="prediction-form">
            <label>
              <span>Innings</span>
              <select
                value={predInnings}
                onChange={(event) => setPredInnings(Number(event.target.value))}
              >
                <option value={1}>1st Innings</option>
                <option value={2}>2nd Innings</option>
              </select>
            </label>

            <label>
              <span>Over</span>
              <select
                value={predOver}
                onChange={(event) => setPredOver(Number(event.target.value))}
              >
                {[1, 2, 3, 4, 5].map((over) => (
                  <option key={over} value={over}>{over}</option>
                ))}
              </select>
            </label>

            <label>
              <span>Runs in over</span>
              <select
                value={predBucket}
                onChange={(event) => setPredBucket(event.target.value)}
              >
                <option value="0-5">0-5 runs</option>
                <option value="6-10">6-10 runs</option>
                <option value="11+">11+ runs</option>
              </select>
            </label>

            <button onClick={submitPrediction} disabled={!user}>
              Lock Prediction
            </button>
          </div>

          {predStatus && <p className="chat-status">{predStatus}</p>}

          {leaderboard.length > 0 && (
            <div className="leaderboard">
              <h3>Leaderboard</h3>
              <ol>
                {leaderboard.slice(0, 10).map((entry, index) => (
                  <li key={entry.user_id}>
                    <span className="lb-rank">{index + 1}</span>
                    <span className="lb-name">{entry.name}</span>
                    <span className="lb-points">{entry.points} pts</span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </section>

        <section className="panel ai-panel">
          <div className="section-heading">
            <h2>Ask Match AI</h2>
            <span className="subheading">GROQ POWERED</span>
          </div>

          <div className="chat-input-area">
            <input
              type="text"
              placeholder="Ask about the match..."
              value={askQuestion}
              onChange={(event) => setAskQuestion(event.target.value)}
              maxLength={500}
            />

            <button onClick={askMatchAI} disabled={!user}>
              Ask
            </button>
          </div>

          {askStatus && <p className="chat-status">{askStatus}</p>}

          {askAnswer && (
            <div className="ai-answer">
              <strong>KrikBuzz AI</strong>
              <p>{askAnswer}</p>
            </div>
          )}
        </section>

        <footer>
          <span>KrikBuzz Live</span>
          <span>Real-time cricket experience</span>
          <section className="panel chat-panel">
            <div className="section-heading">
              <h2>Fan Chat</h2>
              <span className="subheading">LIVE DISCUSSION</span>
            </div>

            <div className="chat-messages">
              {chatMessages.length === 0 ? (
                <p className="empty">No messages yet. Start the conversation!</p>
              ) : (
                chatMessages.map((message) => (
                  <div className="chat-message" key={message.id}>
                    <strong>{message.user_name || message.name || 'Fan'}</strong>
                    <p>{message.text}</p>
                  </div>
                ))
              )}
            </div>

            <div className="chat-input-area">
              <input
                type="text"
                placeholder={user ? 'Type your message...' : 'Log in to chat'}
                value={chatText}
                onChange={(event) => setChatText(event.target.value)}
                maxLength={500}
                disabled={!user}
              />

              <button onClick={sendChatMessage} disabled={!user}>
                Send
              </button>
            </div>

            {chatStatus && (
              <p className="chat-status">{chatStatus}</p>
            )}
          </section>
        </footer>
      </main>
    </div>
  );
}

export default App;
