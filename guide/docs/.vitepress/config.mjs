import { defineConfig } from 'vitepress'

const repo = 'https://github.com/CheStas/ntfy-self-host'

export default defineConfig({
  title: 'Ansible, step by step',
  description: 'Getting started with this repo\'s Ansible config, one small step at a time',
  cleanUrls: true,
  markdown: {
    // Inline `{{ var }}` is Jinja, not Vue: don't let Vue interpret it.
    config(md) {
      const inline = md.renderer.rules.code_inline
      md.renderer.rules.code_inline = (...args) => inline(...args).replace(/^<code/, '<code v-pre')
    },
  },
  lastUpdated: false,
  themeConfig: {
    outline: [2, 3],
    search: { provider: 'local' },
    socialLinks: [{ icon: 'github', link: repo }],
    nav: [
      { text: 'Guide', link: '/' },
      { text: 'Maintain', link: '/maintain' },
      { text: 'Repo', link: repo },
    ],
    sidebar: [
      {
        text: 'Start',
        items: [
          { text: 'Overview', link: '/' },
          { text: '0. Before you start', link: '/00-before-you-start' },
        ],
      },
      {
        text: 'The host',
        items: [
          { text: '1. Inventory', link: '/01-inventory' },
          { text: '2. First playbook: update', link: '/02-first-playbook' },
          { text: '3. Variables', link: '/03-variables' },
          { text: '4. SSH: handlers, validate', link: '/04-ssh' },
          { text: '5. Firewall: templates', link: '/05-firewall' },
          { text: '6. Roles', link: '/06-roles' },
        ],
      },
      {
        text: 'Containers',
        items: [
          { text: '7. First container', link: '/07-first-container' },
          { text: '8. Stacks from compose', link: '/08-stacks' },
          { text: '9. Safety nets & secrets', link: '/09-safety-nets' },
          { text: '10. Monitoring (optional)', link: '/10-monitoring' },
        ],
      },
      {
        text: 'The real thing',
        items: [
          { text: '11. The real config', link: '/11-the-real-config' },
          { text: 'Maintain it', link: '/maintain' },
          { text: 'Test without the VPS', link: '/testing' },
        ],
      },
    ],
    docFooter: { prev: 'Previous step', next: 'Next step' },
  },
})
