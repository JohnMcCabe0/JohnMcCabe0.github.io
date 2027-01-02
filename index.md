---
layout: list
title: "Random John Stuff"
excerpt: "Dangerous to let me have a website. Excel and VBA notes, and a separate shelf of things built with AI."
---

<header class="list__head">
  <h1>{{ site.title }}</h1>
  <p>{{ site.description }}</p>
</header>

<section aria-labelledby="posts">
  <h2 id="posts">My notes</h2>
  {% for post in site.posts %}
  <article class="entry">
    <h3><a href="{{ post.url | relative_url }}">{{ post.title }}</a></h3>
    <p class="entry__meta">{{ post.date | date: "%-d %B %Y" }}{% for c in post.categories %}, <a href="/topics#{{ c | slugify }}">{{ c }}</a>{% endfor %}</p>
    <p>{{ post.excerpt | strip_html | strip }}</p>
  </article>
  {% endfor %}
</section>

<section class="ai-shelf" aria-labelledby="ai">
  <h2 id="ai">Built with AI</h2>
  <p>These aren’t my notes. Claude, an AI assistant, coded and designed them.</p>
  {% include ai-list.html %}
</section>
