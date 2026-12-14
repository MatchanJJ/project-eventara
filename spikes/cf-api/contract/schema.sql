CREATE TYPE public.action_type AS ENUM ('CREATE', 'READ', 'UPDATE', 'DELETE', 'LOGIN', 'LOGOUT', 'VERIFY', 'EXPORT', 'IMPORT');
CREATE TYPE public.age_group AS ENUM ('CHILD', 'TEEN', 'ADULT', 'SENIOR');
CREATE TYPE public.audit_log_status AS ENUM ('SUCCESS', 'FAILURE');
CREATE TYPE public.education_level AS ENUM ('NO_FORMAL_EDUCATION', 'ELEMENTARY_LEVEL', 'ELEMENTARY_GRADUATE', 'JUNIOR_HIGH_SCHOOL_LEVEL', 'JUNIOR_HIGH_SCHOOL_GRADUATE', 'SENIOR_HIGH_SCHOOL_LEVEL', 'SENIOR_HIGH_SCHOOL_GRADUATE', 'VOCATIONAL_TRADE_CERTIFICATE', 'COLLEGE_LEVEL_UNDERGRADUATE', 'ASSOCIATE_DEGREE', 'BACHELORS_DEGREE', 'MASTERS_DEGREE', 'DOCTORATE_DEGREE');
CREATE TYPE public.gender AS ENUM ('MALE', 'FEMALE');
CREATE TYPE public.grant_effect AS ENUM ('ALLOW', 'DENY');
CREATE TYPE public.role_action AS ENUM ('CREATE', 'READ', 'UPDATE', 'DELETE');
CREATE TYPE public.user_status AS ENUM ('ACTIVE', 'INACTIVE', 'LOCKED', 'DELETED');
--
-- PostgreSQL database dump
--


-- Dumped from database version 16.15 (Ubuntu 16.15-0ubuntu0.24.04.1)
-- Dumped by pg_dump version 16.15 (Ubuntu 16.15-0ubuntu0.24.04.1)




--
-- Name: event_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_sessions (
    event_id uuid NOT NULL,
    venue_id uuid NOT NULL,
    title character varying(255) NOT NULL,
    description text,
    start_datetime timestamp with time zone NOT NULL,
    end_datetime timestamp with time zone NOT NULL,
    status character varying(9) NOT NULL,
    max_slots integer,
    id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.events (
    title character varying(255) NOT NULL,
    description text NOT NULL,
    start_date timestamp with time zone NOT NULL,
    end_date timestamp with time zone NOT NULL,
    status character varying(9) NOT NULL,
    created_by uuid NOT NULL,
    banner_url character varying(512),
    id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    email character varying(255) NOT NULL,
    password text NOT NULL,
    onboarding_completed boolean NOT NULL,
    onboarding_completed_at timestamp without time zone,
    accepted_terms boolean NOT NULL,
    accepted_terms_at timestamp without time zone,
    accepted_privacy_policy boolean NOT NULL,
    accepted_privacy_policy_at timestamp without time zone,
    status public.user_status NOT NULL,
    deletion_requested_at timestamp without time zone,
    deletion_scheduled_for timestamp without time zone,
    deletion_requested_by uuid,
    deletion_reason text,
    deleted_at timestamp without time zone,
    id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: venues; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.venues (
    creator_id uuid NOT NULL,
    image_file_id character varying(255),
    name character varying(255) NOT NULL,
    description text,
    address_line character varying(255) NOT NULL,
    city character varying(100) NOT NULL,
    province character varying(100) NOT NULL,
    postal_code character varying(20) NOT NULL,
    region character varying(100) NOT NULL,
    country character varying(100) NOT NULL,
    capacity integer NOT NULL,
    venue_type character varying(7) NOT NULL,
    popularity_count integer DEFAULT 0 NOT NULL,
    usage_count integer DEFAULT 0 NOT NULL,
    is_partner boolean NOT NULL,
    amenities json,
    contact_name character varying(255),
    contact_phone character varying(20),
    contact_email character varying(255),
    id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: event_sessions event_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_sessions
    ADD CONSTRAINT event_sessions_pkey PRIMARY KEY (id);


--
-- Name: events events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_pkey PRIMARY KEY (id);


--
-- Name: users users_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_email_key UNIQUE (email);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: venues venues_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.venues
    ADD CONSTRAINT venues_pkey PRIMARY KEY (id);


--
-- Name: idx_event_sessions_end_datetime; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_event_sessions_end_datetime ON public.event_sessions USING btree (end_datetime);


--
-- Name: idx_event_sessions_event_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_event_sessions_event_id ON public.event_sessions USING btree (event_id);


--
-- Name: idx_event_sessions_start_datetime; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_event_sessions_start_datetime ON public.event_sessions USING btree (start_datetime);


--
-- Name: idx_event_sessions_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_event_sessions_status ON public.event_sessions USING btree (status);


--
-- Name: idx_event_sessions_venue_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_event_sessions_venue_id ON public.event_sessions USING btree (venue_id);


--
-- Name: idx_events_created_by; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_events_created_by ON public.events USING btree (created_by);


--
-- Name: idx_events_end_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_events_end_date ON public.events USING btree (end_date);


--
-- Name: idx_events_start_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_events_start_date ON public.events USING btree (start_date);


--
-- Name: idx_events_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_events_status ON public.events USING btree (status);


--
-- Name: idx_users_deletion_scheduled_for; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_users_deletion_scheduled_for ON public.users USING btree (deletion_scheduled_for);


--
-- Name: idx_users_not_deleted; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_users_not_deleted ON public.users USING btree (id) WHERE (deleted_at IS NULL);


--
-- Name: idx_users_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_users_status ON public.users USING btree (status);


--
-- Name: idx_venues_city; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_venues_city ON public.venues USING btree (city);


--
-- Name: idx_venues_is_partner; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_venues_is_partner ON public.venues USING btree (is_partner);


--
-- Name: idx_venues_name; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_venues_name ON public.venues USING btree (name);


--
-- Name: idx_venues_name_city; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_venues_name_city ON public.venues USING btree (name, city);


--
-- Name: idx_venues_venue_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_venues_venue_type ON public.venues USING btree (venue_type);


--
-- Name: event_sessions event_sessions_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_sessions
    ADD CONSTRAINT event_sessions_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: event_sessions event_sessions_venue_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_sessions
    ADD CONSTRAINT event_sessions_venue_id_fkey FOREIGN KEY (venue_id) REFERENCES public.venues(id) ON DELETE CASCADE;


--
-- Name: events events_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: users users_deletion_requested_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_deletion_requested_by_fkey FOREIGN KEY (deletion_requested_by) REFERENCES public.users(id);


--
-- Name: venues venues_creator_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.venues
    ADD CONSTRAINT venues_creator_id_fkey FOREIGN KEY (creator_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- PostgreSQL database dump complete
--


