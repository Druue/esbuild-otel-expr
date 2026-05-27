CREATE TABLE users_table (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  age INTEGER NOT NULL,
  email VARCHAR(255) NOT NULL UNIQUE
);

INSERT INTO users_table (name, age, email) VALUES
  ('Ada Lovelace', 36, 'ada@example.com'),
  ('Alan Turing', 41, 'alan@example.com'),
  ('Grace Hopper', 85, 'grace@example.com');
