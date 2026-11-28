import { useEffect, useState, type ReactNode } from 'react';
import { Layouts, Page, useFetchClient, useNotification } from '@strapi/strapi/admin';
import {
  Alert, Badge, Box, Button, Checkbox, Field, Flex, Grid, SingleSelect, SingleSelectOption,
  Table, Tbody, Td, TextInput, Th, Thead, Tr, Typography,
} from '@strapi/design-system';

// Settings → Tribune Desk → Integration. Secrets are shown masked and never sent back in
// full; a value set in the environment wins and cannot be changed here.

type AnyRecord = Record<string, any>;

const FIELD_LABELS: [string, string][] = [
  ['title', 'Title'],
  ['slug', 'Slug (uid)'],
  ['excerpt', 'Excerpt / lead'],
  ['body', 'Body (rich text or HTML)'],
  ['featuredImage', 'Featured image (media)'],
  ['author', 'Author (relation)'],
  ['categories', 'Category or categories (relation)'],
  ['tags', 'Tags (relation)'],
  ['seoTitle', 'SEO title (component.field)'],
  ['metaDescription', 'Meta description'],
  ['focusKeyphrase', 'Focus keyphrase'],
  ['aiProvenance', 'AI label (JSON field)'],
  ['socialExclude', 'Keep off Facebook (boolean)'],
];

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <Box background="neutral0" hasRadius shadow="tableShadow" padding={6} marginBottom={6}>
    <Box paddingBottom={4}>
      <Typography variant="delta" tag="h2">{title}</Typography>
    </Box>
    {children}
  </Box>
);

const Text = ({ label, value, onChange, hint, disabled, type = 'text' }: AnyRecord) => (
  <Field.Root hint={hint}>
    <Field.Label>{label}</Field.Label>
    <TextInput type={type} value={value ?? ''} disabled={disabled} onChange={(e: any) => onChange(e.target.value)} />
    <Field.Hint />
  </Field.Root>
);

const Check = ({ label, checked, onChange, hint }: AnyRecord) => (
  <Box paddingBottom={3}>
    <Checkbox checked={Boolean(checked)} onCheckedChange={(v: boolean) => onChange(Boolean(v))}>
      {label}
    </Checkbox>
    {hint ? (
      <Typography variant="pi" textColor="neutral600">{hint}</Typography>
    ) : null}
  </Box>
);

const SettingsPage = () => {
  const { get, put, post } = useFetchClient();
  const { toggleNotification } = useNotification();
  const [data, setData] = useState<AnyRecord | null>(null);
  const [form, setForm] = useState<AnyRecord>({});
  const [log, setLog] = useState<AnyRecord>({ delivery: [], media: [] });
  const [held, setHeld] = useState<AnyRecord[]>([]);
  const [resync, setResync] = useState<AnyRecord | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const { data: d } = await get<AnyRecord>('/tribunedesk/settings');
    setData(d);
    setForm(d.settings);
    const { data: l } = await get<AnyRecord>('/tribunedesk/log');
    setLog(l);
    if (d.settings.mediaEnabled) {
      const h = await post<AnyRecord>('/tribunedesk/actions/held', {}).catch(() => ({ data: { items: [] } as AnyRecord }));
      setHeld(h.data?.items || []);
      const r = await post<AnyRecord>('/tribunedesk/actions/resync', {}).catch(() => ({ data: {} as AnyRecord }));
      setResync(r.data?.resync || null);
    }
  };

  useEffect(() => {
    load().catch(() => toggleNotification({ type: 'danger', message: 'Could not load the Tribune Desk settings.' }));
  }, []);

  if (!data) return <Page.Loading />;

  const set = (key: string, value: unknown) => setForm((f) => ({ ...f, [key]: value }));
  const setField = (key: string, value: string) => setForm((f) => ({ ...f, fields: { ...f.fields, [key]: value } }));
  const setMedia = (key: string, value: string) => setForm((f) => ({ ...f, mediaFields: { ...f.mediaFields, [key]: value } }));
  const env = data.fromEnv || {};
  const attrs: string[] = data.contentTypes.find((c: AnyRecord) => c.uid === form.contentType)?.attributes || [];

  const save = async () => {
    setBusy(true);
    try {
      await put('/tribunedesk/settings', form);
      toggleNotification({ type: 'success', message: 'Saved.' });
      await load();
    } catch (e: any) {
      toggleNotification({ type: 'danger', message: e?.response?.data?.error?.message || 'Not saved.' });
    } finally {
      setBusy(false);
    }
  };

  const action = async (name: string, body: AnyRecord = {}) => {
    setBusy(true);
    try {
      const { data: r } = await post<AnyRecord>(`/tribunedesk/actions/${name}`, body);
      toggleNotification({ type: r?.ok === false ? 'warning' : 'success', message: r?.message || 'Done.' });
      await load();
    } catch {
      toggleNotification({ type: 'danger', message: 'The action failed; see the log below.' });
    } finally {
      setBusy(false);
    }
  };

  const noSecret = !env.webhookSecret && !form.webhookSecret;

  return (
    <Page.Main>
      <Page.Title>Tribune Desk</Page.Title>
      <Layouts.Header
        title="Tribune Desk"
        subtitle="Articles from Tribune Desk, links back, categories and tags, and the media library."
        primaryAction={<Button onClick={save} loading={busy}>Save</Button>}
      />
      <Layouts.Content>
        {noSecret ? (
          <Box paddingBottom={6}>
            <Alert variant="danger" title="No signing secret" closeLabel="Close">
              Every delivery is refused (401) until the signing secret (whsec_…) is set here or in TD_WEBHOOK_SECRET.
            </Alert>
          </Box>
        ) : null}

        <Section title="Connection">
          <Box paddingBottom={4}>
            <Typography variant="omega" fontWeight="bold">Webhook address for Tribune Desk</Typography>
            <Box paddingTop={1}><Typography variant="omega">{data.webhookUrl}</Typography></Box>
            <Typography variant="pi" textColor="neutral600">
              Give it to your Tribune Desk contact or set it in Tribune Desk Settings → Integrations. It must be https on a public host.
            </Typography>
          </Box>
          <Grid.Root gap={4}>
            <Grid.Item col={6} s={12}>
              <Text label="Signing secret (whsec_…)" type="password" value={form.webhookSecret} disabled={env.webhookSecret}
                hint={env.webhookSecret ? 'Set by TD_WEBHOOK_SECRET.' : 'Shown once by Tribune Desk. Two values separated by a space during a rotation.'}
                onChange={(v: string) => set('webhookSecret', v)} />
            </Grid.Item>
            <Grid.Item col={6} s={12}>
              <Text label="CMS API token (tdcms_…)" type="password" value={form.cmsToken} disabled={env.cmsToken}
                hint={env.cmsToken ? 'Set by TD_CMS_TOKEN.' : 'Needs articles:write for the link back; media scopes for the media library.'}
                onChange={(v: string) => set('cmsToken', v)} />
            </Grid.Item>
            <Grid.Item col={6} s={12}>
              <Text label="API address" value={form.apiBase} disabled={env.apiBase} hint="https://api.tribunedesk.com" onChange={(v: string) => set('apiBase', v)} />
            </Grid.Item>
            <Grid.Item col={6} s={12}>
              <Text label="Public site address" value={form.siteUrl} disabled={env.siteUrl} hint="The address of your frontend, for permalinks." onChange={(v: string) => set('siteUrl', v)} />
            </Grid.Item>
            <Grid.Item col={6} s={12}>
              <Text label="Permalink pattern" value={form.permalinkPattern} hint="{siteUrl}, {slug}, {documentId}, {id}" onChange={(v: string) => set('permalinkPattern', v)} />
            </Grid.Item>
            <Grid.Item col={6} s={12}>
              <Text label="Strapi admin address" value={form.adminUrl} disabled={env.adminUrl} hint="For the 'Edit in CMS' link." onChange={(v: string) => set('adminUrl', v)} />
            </Grid.Item>
          </Grid.Root>
        </Section>

        <Section title="Content type and field mapping">
          <Box paddingBottom={4} maxWidth="400px">
            <Field.Root>
              <Field.Label>Content type for articles</Field.Label>
              <SingleSelect value={form.contentType} onChange={(v: string | number) => set('contentType', String(v))}>
                {data.contentTypes.map((c: AnyRecord) => (
                  <SingleSelectOption key={c.uid} value={c.uid}>{c.name} ({c.uid})</SingleSelectOption>
                ))}
              </SingleSelect>
            </Field.Root>
          </Box>
          <Typography variant="pi" textColor="neutral600">
            Attribute names of the content type. A name it does not have is ignored. Attributes: {attrs.join(', ')}
          </Typography>
          <Box paddingTop={4}>
            <Grid.Root gap={4}>
              {FIELD_LABELS.map(([key, label]) => (
                <Grid.Item key={key} col={4} s={12}>
                  <Text label={label} value={form.fields?.[key]} onChange={(v: string) => setField(key, v)} />
                </Grid.Item>
              ))}
              <Grid.Item col={4} s={12}>
                <Text label="Name attribute of categories and tags" value={form.termNameField} onChange={(v: string) => set('termNameField', v)} />
              </Grid.Item>
              <Grid.Item col={4} s={12}>
                <Text label="Name attribute of authors" value={form.authorNameField} onChange={(v: string) => set('authorNameField', v)} />
              </Grid.Item>
              <Grid.Item col={4} s={12}>
                <Text label="E-mail attribute of authors" value={form.authorEmailField} onChange={(v: string) => set('authorEmailField', v)} />
              </Grid.Item>
            </Grid.Root>
          </Box>
        </Section>

        <Section title="Authors">
          <Box paddingBottom={4} maxWidth="400px">
            <Text label="Default author (documentId)" value={form.defaultAuthor}
              hint="Used when the person who sent the article matches no author by mapping or e-mail."
              onChange={(v: string) => set('defaultAuthor', v)} />
          </Box>
          <Table colCount={3} rowCount={(data.people || []).length + 1}>
            <Thead>
              <Tr><Th><Typography variant="sigma">Tribune Desk person</Typography></Th><Th><Typography variant="sigma">E-mail</Typography></Th><Th><Typography variant="sigma">Author documentId</Typography></Th></Tr>
            </Thead>
            <Tbody>
              {(data.people || []).map((p: AnyRecord) => (
                <Tr key={p.td_id}>
                  <Td><Typography>{p.name}</Typography></Td>
                  <Td><Typography>{p.email}</Typography></Td>
                  <Td>
                    <TextInput aria-label="Author documentId" value={form.peopleMap?.[p.td_id] || ''}
                      onChange={(e: any) => set('peopleMap', { ...(form.peopleMap || {}), [p.td_id]: e.target.value })} />
                  </Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        </Section>

        <Section title="Publishing">
          <Check label="Publish immediately" checked={form.publishImmediately} onChange={(v: boolean) => set('publishImmediately', v)}
            hint="A new post without a publication mode from Tribune Desk is published at once instead of kept as a draft." />
          <Check label="Tribune Desk may not publish" checked={form.ignorePublicationMode} onChange={(v: boolean) => set('ignorePublicationMode', v)}
            hint="Publish and schedule from Tribune Desk count as no mode; drafts still work. Off by default." />
          <Check label="Use the Facebook teaser as the excerpt" checked={form.teaserAsExcerpt} onChange={(v: boolean) => set('teaserAsExcerpt', v)} />
        </Section>

        <Section title="Media library (level 4)">
          <Check label="Sync the media library with Tribune Desk" checked={form.mediaEnabled} onChange={(v: boolean) => set('mediaEnabled', v)}
            hint="Only files added after this is on are sent as new; older ones come through a historical import." />
          <Grid.Root gap={4}>
            <Grid.Item col={3} s={12}><Text label="Alt text attribute" value={form.mediaFields?.alt} onChange={(v: string) => setMedia('alt', v)} /></Grid.Item>
            <Grid.Item col={3} s={12}><Text label="Caption attribute" value={form.mediaFields?.caption} onChange={(v: string) => setMedia('caption', v)} /></Grid.Item>
            <Grid.Item col={3} s={12}><Text label="Title attribute (optional)" value={form.mediaFields?.title} onChange={(v: string) => setMedia('title', v)} /></Grid.Item>
            <Grid.Item col={3} s={12}><Text label="Public address of files" value={form.mediaBaseUrl} disabled={env.mediaBaseUrl} hint="For relative upload URLs." onChange={(v: string) => set('mediaBaseUrl', v)} /></Grid.Item>
          </Grid.Root>
          {form.mediaEnabled ? (
            <Box paddingTop={4}>
              <Typography variant="omega" fontWeight="bold">Held batches</Typography>
              <Typography variant="pi" textColor="neutral600" tag="p">
                Tribune Desk holds a batch past the mass-change threshold. The sync never decides it: you do.
              </Typography>
              {held.length === 0 ? <Typography variant="pi">None.</Typography> : null}
              {held.map((h) => (
                <Flex key={h.id} gap={2} paddingTop={2}>
                  <Badge>{h.state}</Badge>
                  <Typography>{h.direction} · {h.count} change(s) · {h.created_at}</Typography>
                  {h.state === 'pending' ? (
                    <>
                      <Button size="S" onClick={() => action('decide', { held_id: h.id, decision: 'send' })}>Send</Button>
                      <Button size="S" variant="danger-light" onClick={() => action('decide', { held_id: h.id, decision: 'discard' })}>Discard</Button>
                    </>
                  ) : null}
                </Flex>
              ))}
              <Box paddingTop={4}>
                <Typography variant="omega" fontWeight="bold">Resync</Typography>
                {resync ? (
                  <Flex gap={2} paddingTop={2}>
                    <Typography>
                      Preview {resync.direction}: {resync.differences} difference(s), ready until {resync.expires_at || '—'}. The sync waits for you.
                    </Typography>
                    <Button size="S" onClick={() => action('resync-confirm')}>Confirm</Button>
                  </Flex>
                ) : (
                  <Flex gap={2} paddingTop={2}>
                    <Typography variant="pi">No preview open.</Typography>
                    <Button size="S" variant="secondary" onClick={() => action('resync-start', { direction: 'td_to_cms' })}>Preview: Tribune Desk wins</Button>
                    <Button size="S" variant="secondary" onClick={() => action('resync-start', { direction: 'cms_to_td' })}>Preview: Strapi wins</Button>
                  </Flex>
                )}
              </Box>
            </Box>
          ) : null}
        </Section>

        <Section title="Tools">
          <Flex gap={2} wrap="wrap">
            <Button variant="secondary" onClick={() => action('image-hosts')}>Read image hosts</Button>
            <Button variant="secondary" onClick={() => action('backfill')}>Send links of published posts (backfill)</Button>
            <Button variant="secondary" onClick={() => action('taxonomy')}>Send all categories and tags</Button>
          </Flex>
          <Box paddingTop={3}>
            <Typography variant="pi" textColor="neutral600">Image hosts in use: {(data.imageHosts || []).join(', ') || 'not read yet'}</Typography>
          </Box>
        </Section>

        <Section title="Log">
          {(['delivery', 'media'] as const).map((ch) => (
            <Box key={ch} paddingBottom={4}>
              <Typography variant="omega" fontWeight="bold">{ch === 'delivery' ? 'Deliveries, links back, categories' : 'Media library'}</Typography>
              <Table colCount={3} rowCount={(log[ch] || []).length + 1}>
                <Thead>
                  <Tr><Th><Typography variant="sigma">When</Typography></Th><Th><Typography variant="sigma">Article</Typography></Th><Th><Typography variant="sigma">What</Typography></Th></Tr>
                </Thead>
                <Tbody>
                  {(log[ch] || []).map((row: AnyRecord) => (
                    <Tr key={row.id}>
                      <Td><Typography variant="pi">{new Date(row.created_at).toLocaleString()}</Typography></Td>
                      <Td><Typography variant="pi">{row.article_id || ''}</Typography></Td>
                      <Td><Typography variant="pi" textColor={row.level === 'info' ? 'neutral800' : 'danger600'}>{row.message}</Typography></Td>
                    </Tr>
                  ))}
                </Tbody>
              </Table>
            </Box>
          ))}
        </Section>
      </Layouts.Content>
    </Page.Main>
  );
};

export default SettingsPage;
