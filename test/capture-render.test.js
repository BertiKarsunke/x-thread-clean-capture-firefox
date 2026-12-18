const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

function buildThread() {
  return {
    authorHandle: '@alice',
    authorName: 'Alice',
    sourceUrl: 'https://x.com/alice/status/100',
    capturedAt: '2026-06-01T00:00:00.000Z',
    tweets: [{
      index: 1,
      statusId: '100',
      handle: '@alice',
      authorName: 'Alice',
      text: 'Two attached images',
      time: '2026-06-01T00:00:00.000Z',
      links: [],
      media: [
        { type: 'image', dataUrl: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', alt: 'first image' },
        { type: 'image', dataUrl: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', alt: 'second image' }
      ]
    }],
    additionalTweets: []
  };
}

async function loadCapturePage(thread, settings = null, avatarResponse = null) {
  const html = fs.readFileSync('capture.html', 'utf8').replace('<script src="capture.js"></script>', '');
  const dom = new JSDOM(html, {
    url: 'https://example.test/capture.html',
    runScripts: 'dangerously',
    pretendToBeVisual: true
  });
  if (avatarResponse) {
    dom.window.Image.prototype.decode = async function () {
      if (this.src.endsWith(',invalid')) throw new Error('Fixture decoding failure');
    };
  }
  dom.window.browser = {
    runtime: {
      sendMessage: async (message) => {
        if (message.type === 'X_THREAD_CAPTURE_GET_SETTINGS') return { ok: true, settings };
        if (message.type === 'X_THREAD_CAPTURE_GET') return { ok: true, thread };
        if (message.type === 'X_THREAD_CAPTURE_FETCH_AVATAR' && avatarResponse) return avatarResponse(message.url);
        return { ok: true };
      }
    }
  };
  dom.window.eval(fs.readFileSync('capture.js', 'utf8'));
  await new Promise((resolve) => dom.window.setTimeout(resolve, 0));
  await new Promise((resolve) => dom.window.setTimeout(resolve, 0));
  return dom;
}

test('capture page renders multiple attached images sequentially instead of as a grid', async () => {
  const dom = await loadCapturePage(buildThread());

  const mediaContainer = dom.window.document.querySelector('.mediaStack');
  const figures = [...dom.window.document.querySelectorAll('.mediaFigure')];
  const tweetAuthor = dom.window.document.querySelector('.tweetAuthor');

  assert.ok(mediaContainer, 'expected multi-image media to use the sequential mediaStack container');
  assert.equal(dom.window.document.querySelector('.mediaGrid'), null);
  assert.equal(dom.window.document.querySelector('.mediaOwnerBadge'), null);
  assert.equal(dom.window.document.querySelector('figcaption'), null);
  assert.equal(tweetAuthor.textContent.trim(), 'Alice @alice');
  assert.deepEqual(figures.map((figure) => figure.querySelector('img').alt), ['first image', 'second image']);
});


test('capture defaults to Lights out and preserves saved Dim and Light preferences', async () => {
  for (const [settings, expected] of [
    [null, 'dark'],
    [{ theme: 'dim' }, 'dim'],
    [{ theme: 'light' }, 'light'],
    [{ theme: 'invalid' }, 'dark']
  ]) {
    const dom = await loadCapturePage(buildThread(), settings);
    try {
      const { document } = dom.window;
      assert.equal(document.querySelector('#capture').dataset.theme, expected);
      assert.equal(document.querySelector('#theme').value, expected);
    } finally {
      dom.window.close();
    }
  }
});

test('changing the theme and text size updates the capture preview', async () => {
  const dom = await loadCapturePage(buildThread());
  try {
    const { document, Event } = dom.window;
    const theme = document.querySelector('#theme');
    theme.value = 'dim';
    document.querySelector('#fontScale').value = '120';
    theme.dispatchEvent(new Event('change'));
    const capture = document.querySelector('#capture');
    assert.equal(capture.dataset.theme, 'dim');
    assert.equal(capture.style.getPropertyValue('--capture-font-size'), '18px');
  } finally {
    dom.window.close();
  }
});

test('thread markers use author initials and stop at the last visible post', async () => {
  const thread = buildThread();
  thread.tweets.push({
    index: 2, statusId: '101', handle: '@bob', text: 'Next post'
  });
  const dom = await loadCapturePage(thread);
  try {
    const { document } = dom.window;
    const posts = document.querySelectorAll('.tweet');
    assert.equal(posts[0].querySelector('.authorInitial').textContent, 'A');
    assert.equal(posts[1].querySelector('.authorInitial').textContent, 'B');
    assert.equal(posts[0].querySelector('.tweetMarker').getAttribute('aria-hidden'), 'true');
    assert.equal(posts[0].classList.contains('leadTweet'), true);
    assert.equal(posts[0].classList.contains('threadContinues'), true);
    assert.equal(posts[1].classList.contains('threadContinues'), false);
    posts[1].querySelector('.tweetVisibility').click();
    assert.equal(document.querySelector('.tweet:not(.hiddenTweet)').classList.contains('threadContinues'), false);
  } finally {
    dom.window.close();
  }
});

test('capture shares inlined author photos and uses initials on download or decode failure', async () => {
  const thread = buildThread();
  const authorPhoto = 'https://pbs.twimg.com/profile_images/1/alice.png';
  const quotePhoto = 'https://pbs.twimg.com/profile_images/2/bob.png';
  const missingPhoto = 'https://pbs.twimg.com/profile_images/3/denied.png';
  const brokenPhoto = 'https://pbs.twimg.com/profile_images/4/broken.png';
  thread.tweets[0].avatarUrl = authorPhoto;
  thread.tweets[0].quotedTweet = { authorName: 'Bob', handle: '@bob', avatarUrl: quotePhoto };
  thread.tweets.push(
    { index: 2, statusId: '101', handle: '@alice', avatarUrl: authorPhoto },
    { index: 3, statusId: '102', handle: '@denied', avatarUrl: missingPhoto },
    { index: 4, statusId: '103', handle: '@broken', avatarUrl: brokenPhoto }
  );
  const requests = [];
  const dom = await loadCapturePage(thread, null, (url) => {
    requests.push(url);
    if (url === missingPhoto) return { ok: false };
    if (url === brokenPhoto) return { ok: true, dataUrl: 'data:image/png;base64,invalid' };
    return { ok: true, dataUrl: url === authorPhoto ? 'data:image/png;base64,YWxpY2U=' : 'data:image/png;base64,Ym9i' };
  });
  try {
    const { document } = dom.window;
    const posts = document.querySelectorAll('.tweet');
    assert.equal(requests.filter((url) => url === authorPhoto).length, 1);
    assert.equal(posts[0].querySelector('.tweetMarker img').getAttribute('src'), 'data:image/png;base64,YWxpY2U=');
    assert.equal(posts[0].querySelector('.quoteTop img').getAttribute('src'), 'data:image/png;base64,Ym9i');
    assert.equal(posts[1].querySelector('.tweetMarker img').getAttribute('src'), 'data:image/png;base64,YWxpY2U=');
    for (const [post, initial] of [[posts[2], 'D'], [posts[3], 'B']]) {
      assert.equal(post.querySelector('.tweetMarker img'), null);
      assert.equal(post.querySelector('.authorInitial').textContent, initial);
    }
  } finally {
    dom.window.close();
  }
});
