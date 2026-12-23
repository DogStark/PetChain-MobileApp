-- Create forum tables: posts, answers, votes
CREATE TABLE IF NOT EXISTS forum_posts (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  species VARCHAR(50),
  breed VARCHAR(100),
  author_id UUID,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now()
);

CREATE TABLE IF NOT EXISTS forum_answers (
  id SERIAL PRIMARY KEY,
  post_id INTEGER NOT NULL REFERENCES forum_posts(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  author_id UUID,
  verified BOOLEAN DEFAULT FALSE,
  votes INTEGER DEFAULT 0,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now()
);

CREATE TABLE IF NOT EXISTS forum_votes (
  id SERIAL PRIMARY KEY,
  answer_id INTEGER NOT NULL REFERENCES forum_answers(id) ON DELETE CASCADE,
  user_id UUID NOT NULL,
  delta SMALLINT NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now(),
  UNIQUE (answer_id, user_id)
);

-- Forum moderation: content reports, moderation state, and posting suspensions
CREATE TABLE IF NOT EXISTS forum_reports (
  id SERIAL PRIMARY KEY,
  target_type VARCHAR(10) NOT NULL CHECK (target_type IN ('post', 'comment')),
  target_id INTEGER NOT NULL,
  reporter_id UUID NOT NULL,
  reason VARCHAR(20) NOT NULL CHECK (reason IN ('spam', 'harassment', 'misinformation', 'other')),
  details TEXT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now(),
  UNIQUE (target_type, target_id, reporter_id)
);

CREATE INDEX IF NOT EXISTS idx_forum_reports_target ON forum_reports (target_type, target_id);

ALTER TABLE forum_posts
  ADD COLUMN IF NOT EXISTS moderation_status VARCHAR(20) NOT NULL DEFAULT 'visible'
    CHECK (moderation_status IN ('visible', 'pending_review', 'removed', 'escalated')),
  ADD COLUMN IF NOT EXISTS removed_at TIMESTAMP WITH TIME ZONE;

ALTER TABLE forum_answers
  ADD COLUMN IF NOT EXISTS moderation_status VARCHAR(20) NOT NULL DEFAULT 'visible'
    CHECK (moderation_status IN ('visible', 'pending_review', 'removed', 'escalated')),
  ADD COLUMN IF NOT EXISTS removed_at TIMESTAMP WITH TIME ZONE;

CREATE TABLE IF NOT EXISTS forum_moderation_actions (
  id SERIAL PRIMARY KEY,
  target_type VARCHAR(10) NOT NULL CHECK (target_type IN ('post', 'comment')),
  target_id INTEGER NOT NULL,
  moderator_id UUID NOT NULL,
  action VARCHAR(20) NOT NULL CHECK (action IN ('approve', 'remove', 'escalate')),
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now()
);

CREATE TABLE IF NOT EXISTS forum_posting_suspensions (
  id SERIAL PRIMARY KEY,
  user_id UUID NOT NULL,
  reason TEXT,
  suspended_until TIMESTAMP WITH TIME ZONE NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_forum_suspensions_user ON forum_posting_suspensions (user_id, suspended_until);
