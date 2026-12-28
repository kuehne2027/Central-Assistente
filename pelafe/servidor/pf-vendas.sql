create table if not exists public.pf_vendas_cfg(id int primary key default 1 check(id=1), data jsonb not null);
create table if not exists public.pf_vendas_pag(pedido text primary key, pago boolean not null default false, via text, valor numeric, ref text, em timestamptz, url text, url_valor numeric);
create table if not exists public.pf_vendas_contato(chave text primary key, tel text not null, nome text not null default '', aceita boolean not null default false, nota text not null default '', retorno date, pausado_ate timestamptz, ultima_entrada timestamptz, chamar boolean not null default false, criado timestamptz not null default now());
create table if not exists public.pf_vendas_msg(id bigint generated always as identity primary key, chave text not null, de text not null check(de in('cliente','robo','equipe')), texto text not null, wamid text unique, quando timestamptz not null default now());
create index if not exists pf_vendas_msg_ch on public.pf_vendas_msg(chave, quando desc);
alter table public.pf_vendas_cfg enable row level security;
alter table public.pf_vendas_pag enable row level security;
alter table public.pf_vendas_contato enable row level security;
alter table public.pf_vendas_msg enable row level security;
revoke all on public.pf_vendas_cfg, public.pf_vendas_pag, public.pf_vendas_contato, public.pf_vendas_msg from anon, authenticated;

insert into public.pf_vendas_cfg(id,data) values(1,'{"inicio":"2027-01-06","horario":{"1":["09:00","18:00"],"2":["09:00","18:00"],"3":["09:00","18:00"],"4":["09:00","18:00"],"5":["09:00","18:00"],"6":["09:00","12:00"]},"pixChave":"","pixNome":"PELA FE RESTAURANTE","pixCidade":"RIO DE JANEIRO","endereco":"Condomínio Flex Tower, Av. Abelardo Bueno, 3330, Barra Olímpica","link":"https://kuehne2027.github.io/Central-Assistente/pelafe/delivery.html","bot":true,"avisar":true,"boasvindas":"Olá! Aqui é do Pela Fé Restaurante. Como posso ajudar?"}') on conflict do nothing;

-- DDD + 8 últimos dígitos: casa o número com e sem o nono dígito
create or replace function public.pf_vendas_chave(t text) returns text language sql immutable set search_path to '' as $$
  select case when length(d)>=10 then left(d,2)||right(d,8) else d end from (select case when length(x) in (12,13) and x like '55%' then substr(x,3) else x end d from (select regexp_replace(coalesce(t,''),'[^0-9]','','g') x) a) b $$;

create or replace function public.pf_vendas_fechado() returns text language plpgsql stable security definer set search_path to '' as $$
declare c jsonb; n timestamp := now() at time zone 'America/Sao_Paulo'; h jsonb;
begin
  select data into c from public.pf_vendas_cfg where id=1;
  if coalesce(c->>'inicio','')<>'' and n::date < (c->>'inicio')::date then return 'Abrimos em '||to_char((c->>'inicio')::date,'DD/MM/YYYY')||'.'; end if;
  if coalesce(public.pf_loja()->>'pausado','false')='true' then return 'Os pedidos estão pausados agora. Tente daqui a pouco.'; end if;
  h := c->'horario'->(extract(dow from n)::int::text);
  if h is null or jsonb_typeof(h)<>'array' then return 'Hoje estamos fechados.'; end if;
  if n::time < (h->>0)::time then return 'Abrimos hoje às '||(h->>0)||'.'; end if;
  if n::time >= (h->>1)::time then return 'Já encerramos os pedidos de hoje.'; end if;
  return null;
end $$;

-- página do cliente
create or replace function public.pf_venda_pix() returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object('chave',data->'pixChave','nome',data->'pixNome','cidade',data->'pixCidade') from public.pf_vendas_cfg where id=1 $$;
create or replace function public.pf_venda_pago(oid text) returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object('pago',coalesce(g.pago,false),'taxaCombinar',coalesce(d.data->'taxaCombinar','false'::jsonb)) from public.pf_docs d left join public.pf_vendas_pag g on g.pedido=d.id where d.col='pedidos' and d.id=oid and not d.deleted $$;
create or replace function public.pf_venda_aceita(oid text) returns void language sql security definer set search_path to '' as $$
  insert into public.pf_vendas_contato(chave,tel,nome,aceita) select public.pf_vendas_chave(d.data->>'tel'),d.data->>'tel',d.data->>'nome',true from public.pf_docs d where d.col='pedidos' and d.id=oid and not d.deleted and (d.data->>'criado')::timestamptz>now()-interval '10 minutes'
  on conflict(chave) do update set aceita=true $$;

-- painel: usa a mesma senha do painel de pedidos (pf_push recusa chave errada)
create or replace function public.pf_vendas(k text, acao text, d jsonb default '{}') returns jsonb language plpgsql security definer set search_path to '' as $$
declare ch text := public.pf_vendas_chave(d->>'tel');
begin
  perform public.pf_push(k,'[]'::jsonb);
  if acao='vivo' then
    return jsonb_build_object('cfg',(select data from public.pf_vendas_cfg where id=1),'chamar',(select count(*) from public.pf_vendas_contato where chamar),
      'pag',coalesce((select jsonb_object_agg(g.pedido,jsonb_build_object('pago',g.pago,'via',g.via,'valor',g.valor)) from public.pf_vendas_pag g where g.em>now()-interval '7 days'),'{}'));
  elsif acao='clientes' then
    return coalesce((select jsonb_agg(jsonb_build_object('chave',b.chave,'tel',b.tel,'nome',b.nome,'aceita',coalesce(c.aceita,false),'nota',coalesce(c.nota,''),'retorno',c.retorno,'chamar',coalesce(c.chamar,false),'pausado',coalesce(c.pausado_ate>now(),false),'janela',coalesce(c.ultima_entrada>now()-interval '1430 minutes',false),
        'pedidos',coalesce(a.n,0),'total',coalesce(a.s,0),'ultimo',a.u,'prato',a.p,'previa',m.texto,'previaDe',m.de,'previaEm',m.quando))
      from (select distinct on (chave) * from (
          select chave,tel,nome,1 o from public.pf_vendas_contato where nome<>''
          union all select public.pf_vendas_chave(x.data->>'tel'),x.data->>'tel',x.data->>'nome',2 from public.pf_docs x where x.col='clientes' and not x.deleted
          union all select public.pf_vendas_chave(x.data->>'tel'),x.data->>'tel',x.data->>'nome',3 from public.pf_docs x where x.col='pedidos' and not x.deleted
          union all select chave,tel,nome,4 from public.pf_vendas_contato) u where length(chave)>=10 order by chave,o) b
      left join public.pf_vendas_contato c on c.chave=b.chave
      left join lateral (select count(*) n,sum((x.data->>'total')::numeric) s,max(x.data->>'criado') u,(array_agg(x.data->'itens'->0->>'nome' order by x.data->>'criado' desc))[1] p from public.pf_docs x where x.col='pedidos' and not x.deleted and x.data->>'status'='entregue' and public.pf_vendas_chave(x.data->>'tel')=b.chave) a on true
      left join lateral (select texto,de,quando from public.pf_vendas_msg where chave=b.chave order by quando desc,id desc limit 1) m on true),'[]');
  elsif acao='msgs' then return coalesce((select jsonb_agg(jsonb_build_object('de',m.de,'texto',m.texto,'quando',m.quando) order by m.quando,m.id) from (select * from public.pf_vendas_msg where chave=ch order by quando desc,id desc limit 80) m),'[]');
  elsif acao='pago' then
    insert into public.pf_vendas_pag(pedido,pago,via,valor,em) select x.id,(d->>'pago')::boolean,'Pix',(x.data->>'total')::numeric,now() from public.pf_docs x where x.col='pedidos' and x.id=d->>'id'
      on conflict(pedido) do update set pago=excluded.pago,via=coalesce(public.pf_vendas_pag.via,excluded.via),valor=excluded.valor,em=now();
  elsif acao='cfg' then update public.pf_vendas_cfg set data=data||d where id=1;
  elsif acao='contato' then
    if length(ch)<10 then raise exception 'Telefone inválido' using errcode='P0001'; end if;
    insert into public.pf_vendas_contato(chave,tel,nome,nota,retorno) values(ch,d->>'tel',left(coalesce(d->>'nome',''),80),left(coalesce(d->>'nota',''),500),nullif(d->>'retorno','')::date)
      on conflict(chave) do update set nota=excluded.nota,retorno=excluded.retorno;
  elsif acao='robo' then update public.pf_vendas_contato set pausado_ate=case when (d->>'pausar')::boolean then now()+interval '12 hours' end,chamar=false where chave=ch;
  elsif acao='apagar' then delete from public.pf_vendas_msg where chave=ch; delete from public.pf_vendas_contato where chave=ch;
  else raise exception 'acao' using errcode='P0001'; end if;
  return '{"ok":true}'::jsonb;
end $$;

-- só o servidor (função pf-vendas) usa
create or replace function public.pf_vendas_srv(acao text, d jsonb default '{}') returns jsonb language plpgsql security definer set search_path to '' as $$
declare ch text := public.pf_vendas_chave(d->>'tel'); c record; n int; nid bigint;
begin
  if acao='sessao' then begin perform public.pf_push(d->>'k','[]'::jsonb); return 'true'::jsonb; exception when others then return 'false'::jsonb; end;
  elsif acao='cfg' then return (select data from public.pf_vendas_cfg where id=1)||jsonb_build_object('fechado',public.pf_vendas_fechado(),'tempo',public.pf_loja()->'tempo','hoje',extract(dow from now() at time zone 'America/Sao_Paulo')::int,
    'dia',(select x.data->'ids' from public.pf_docs x where x.col='config' and x.id='dia' and not x.deleted and x.data->>'data'=to_char(now() at time zone 'America/Sao_Paulo','YYYY-MM-DD')));
  elsif acao='pedido' then return (select x.data||jsonb_build_object('id',x.id,'pago',coalesce(g.pago,false),'url',case when g.url_valor=(x.data->>'total')::numeric then g.url end) from public.pf_docs x left join public.pf_vendas_pag g on g.pedido=x.id where x.col='pedidos' and x.id=d->>'id' and not x.deleted);
  elsif acao='url' then insert into public.pf_vendas_pag(pedido,url,url_valor,em) values(d->>'id',d->>'url',(d->>'valor')::numeric,now()) on conflict(pedido) do update set url=excluded.url,url_valor=excluded.url_valor;
  elsif acao='pago' then
    insert into public.pf_vendas_pag(pedido,pago,via,valor,ref,em) select x.id,true,d->>'via',(d->>'valor')::numeric,d->>'ref',now() from public.pf_docs x where x.col='pedidos' and x.id=d->>'id' and not x.deleted and (d->>'valor')::numeric>=(x.data->>'total')::numeric
      on conflict(pedido) do update set pago=true,via=excluded.via,valor=excluded.valor,ref=excluded.ref,em=now() where not public.pf_vendas_pag.pago;
    return coalesce((select to_jsonb(pago) from public.pf_vendas_pag where pedido=d->>'id'),'false'::jsonb);
  elsif acao='recebeu' then
    insert into public.pf_vendas_msg(chave,de,texto,wamid) values(ch,'cliente',left(d->>'texto',2000),d->>'wamid') on conflict(wamid) do nothing returning id into nid;
    if nid is null then return '{"dup":true}'::jsonb; end if;
    delete from public.pf_vendas_msg where quando<now()-interval '90 days';
    insert into public.pf_vendas_contato(chave,tel,nome,ultima_entrada) values(ch,d->>'tel',left(coalesce(d->>'nome',''),80),now())
      on conflict(chave) do update set ultima_entrada=now(),tel=excluded.tel,nome=case when public.pf_vendas_contato.nome='' then excluded.nome else public.pf_vendas_contato.nome end returning * into c;
    return jsonb_build_object('pausado',coalesce(c.pausado_ate>now(),false),'pedido',(select x.data||jsonb_build_object('id',x.id,'pago',exists(select 1 from public.pf_vendas_pag g where g.pedido=x.id and g.pago)) from public.pf_docs x where x.col='pedidos' and not x.deleted and public.pf_vendas_chave(x.data->>'tel')=ch and (x.data->>'criado')::timestamptz>now()-interval '24 hours' order by x.data->>'criado' desc limit 1));
  elsif acao='enviou' then insert into public.pf_vendas_msg(chave,de,texto,wamid) values(ch,d->>'de',left(d->>'texto',2000),d->>'wamid') on conflict(wamid) do nothing;
    if d->>'de'='equipe' then update public.pf_vendas_contato set pausado_ate=greatest(coalesce(pausado_ate,now()),now()+interval '2 hours'),chamar=false where chave=ch; end if;
  elsif acao='chamar' then update public.pf_vendas_contato set chamar=true,pausado_ate=now()+interval '2 hours' where chave=ch;
  elsif acao='parar' then update public.pf_vendas_contato set aceita=false where chave=ch;
  elsif acao='janela' then return coalesce((select jsonb_build_object('aberta',coalesce(ultima_entrada>now()-interval '1430 minutes',false),'tel',tel) from public.pf_vendas_contato where chave=ch),'{}'::jsonb);
  end if;
  return '{"ok":true}'::jsonb;
end $$;

revoke all on function public.pf_vendas_chave(text),public.pf_vendas_fechado(),public.pf_venda_pix(),public.pf_venda_pago(text),public.pf_venda_aceita(text),public.pf_vendas(text,text,jsonb),public.pf_vendas_srv(text,jsonb) from public,anon,authenticated;
grant execute on function public.pf_venda_pix(),public.pf_venda_pago(text),public.pf_venda_aceita(text),public.pf_vendas(text,text,jsonb) to anon,authenticated;
grant execute on function public.pf_vendas_srv(text,jsonb) to service_role;
